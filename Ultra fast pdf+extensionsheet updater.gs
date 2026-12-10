
// Web App HTML Interface Open karne ke liye
function doGet() {
  return HtmlService.createHtmlOutputFromFile('Index')
    .setTitle('Fee Update Settings')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

// Column Letter ko Number mein badalne ka function
function colLetterToNumber(colStr) {
  if (!colStr) return 0;
  colStr = String(colStr).trim().toUpperCase();
  if (/^\d+$/.test(colStr)) return Number(colStr);
  
  var num = 0;
  for (var i = 0; i < colStr.length; i++) {
    num = num * 26 + (colStr.charCodeAt(i) - 64);
  }
  return num;
}

// Default Configs List
function getDefaultConfigs() {
  var customDefault = PropertiesService.getScriptProperties().getProperty('CUSTOM_DEFAULT_CONFIGS');
  if (customDefault) {
    return JSON.parse(customDefault);
  }

  var activeId = SpreadsheetApp.getActiveSpreadsheet() ? SpreadsheetApp.getActiveSpreadsheet().getId() : "";
  return [
    { sheetId: activeId, tabName: "Sheet2", admCol: "B", updateCol: "P" },
    { sheetId: activeId, tabName: "Sheet1", admCol: "B", updateCol: "L" },
    { sheetId: "12jqP3qUidcvCWVK2JCb4Hi9ywgxCI3Al8gqE0faqa68", tabName: "Oct.26 Pending Details - 27.10.2026", admCol: "B", updateCol: "L" },
    { sheetId: "12jqP3qUidcvCWVK2JCb4Hi9ywgxCI3Al8gqE0faqa68", tabName: "April.26 Pending Details - 03.10.2026", admCol: "B", updateCol: "P" }
  ];
}

// Saved Configs laane ke liye
function getSavedConfigs() {
  var prop = PropertiesService.getScriptProperties().getProperty('SHEET_CONFIGS');
  return prop ? JSON.parse(prop) : getDefaultConfigs();
}

// Settings save karne ke liye
function saveConfigs(configs) {
  PropertiesService.getScriptProperties().setProperty('SHEET_CONFIGS', JSON.stringify(configs));
  return "Settings Successfully Saved!";
}

// Current settings ko hi permanent Default banane ke liye
function saveAsDefault(configs) {
  var jsonStr = JSON.stringify(configs);
  var props = PropertiesService.getScriptProperties();
  props.setProperty('CUSTOM_DEFAULT_CONFIGS', jsonStr);
  props.setProperty('SHEET_CONFIGS', jsonStr);
  return "Current List Saved as New Default!";
}

// Settings ko wapas Default par reset karne ke liye
function resetToDefault() {
  var defaults = getDefaultConfigs();
  PropertiesService.getScriptProperties().setProperty('SHEET_CONFIGS', JSON.stringify(defaults));
  return defaults;
}

// STEP 1: Raw Text se sabhi Students ki List nikalne ka Function
function extractStudentsList(rawText, errorLogs) {
  var students = [];
  var months = [
    "APRIL", "MAY", "JUNE", "JULY", "AUGUST",
    "SEPTEMBER", "OCTOBER", "NOVEMBER", "DECEMBER",
    "JANUARY", "FEBRUARY", "MARCH"
  ];

  var blocks = rawText.split(/(?=ADMISSION\s*NO\.?\s*[:\-]?)/i);
  var globalDateMatch = rawText.match(/\b\d{1,2}[\/.-]\d{1,2}[\/.-]\d{2,4}\b/);
  var fallbackDate = globalDateMatch ? globalDateMatch[0] : "";

  for (var b = 0; b < blocks.length; b++) {
    var block = blocks[b].trim();
    if (!block) continue;

    var admMatch = block.match(/ADMISSION\s*NO\.?\s*[:\-]?\s*([A-Z0-9\/-]+)/i);
    if (!admMatch) continue;

    var admissionNo = admMatch[1];
    var targetAdm = String(admissionNo).replace(/\s/g, "").toUpperCase();

    var dateMatch = block.match(/\b\d{1,2}[\/.-]\d{1,2}[\/.-]\d{2,4}\b/);
    var date = dateMatch ? dateMatch[0] : fallbackDate;

    if (!date) {
      errorLogs.push([new Date(), "Date not found for Admission No: " + admissionNo, block]);
      continue;
    }

    var monthYear = "";
    var highestMonthIndex = -1;
    var lines = block.split(/\r?\n/);

    for (var i = 0; i < lines.length; i++) {
      var upper = lines[i].toUpperCase();
      if (/FEES|CHARGE|MONTHLY/.test(upper)) {
        for (var m = 0; m < months.length; m++) {
          var p = upper.indexOf(months[m]);
          if (p >= 0 && m > highestMonthIndex) {
            highestMonthIndex = m;
            var year = lines[i].substring(p).match(/^[A-Za-z]+\s*(\d{2,4})/);
            monthYear = months[m].charAt(0) + months[m].slice(1).toLowerCase() + (year ? " " + year[1] : "");
          }
        }
      }
    }

    if (!monthYear) {
      errorLogs.push([new Date(), "Month not found for Admission No: " + admissionNo, JSON.stringify({ admissionNo: admissionNo, date: date })]);
      continue;
    }

    students.push({
      admissionNo: admissionNo,
      targetAdm: targetAdm,
      monthYear: monthYear,
      date: date,
      valueToWrite: "Fee Deposited upto " + monthYear + " dated on " + date
    });
  }

  return students;
}
// STEP 2: Ultra-Fast Batch Webhook Function (3-4 Seconds Execution)
function doPost(e) {
  var errorLogs = [];
  try {
    var rawText = JSON.parse(e.postData.contents).rawText;
    if (!rawText) return response("error", "rawText missing");

    var studentList = extractStudentsList(rawText, errorLogs);
    if (studentList.length === 0) {
      errorLogs.push([new Date(), "No valid student details found in rawText", rawText]);
      flushErrorLogs(errorLogs);
      return response("failed", "Koi bhi valid Admission No, Date ya Month nahi mila");
    }

    var configs = getSavedConfigs();
    var spreadsheetCache = {};
    
    // Har student ke update status ko track karne ke liye map banayein
    var studentStatusMap = {};
    for (var s = 0; s < studentList.length; s++) {
      studentStatusMap[studentList[s].targetAdm] = {
        student: studentList[s],
        sheets: []
      };
    }

    // SHEET-FIRST LOOP: Har sheet ko sirf 1 baar kholein aur 1 hi baar write karein
    for (var c = 0; c < configs.length; c++) {
      var cfg = configs[c];
      try {
        var ss = spreadsheetCache[cfg.sheetId];
        if (!ss) {
          ss = cfg.sheetId ? SpreadsheetApp.openById(cfg.sheetId) : SpreadsheetApp.getActiveSpreadsheet();
          spreadsheetCache[cfg.sheetId] = ss;
        }

        var sheet = ss ? ss.getSheetByName(cfg.tabName) : null;
        if (!sheet) {
          errorLogs.push([new Date(), "Sheet/Tab not found", cfg.tabName]);
          for (var s = 0; s < studentList.length; s++) {
            studentStatusMap[studentList[s].targetAdm].sheets.push({ tab: cfg.tabName, status: false });
          }
          continue;
        }

        var lastRow = sheet.getLastRow();
        if (lastRow < 5) {
          for (var s = 0; s < studentList.length; s++) {
            studentStatusMap[studentList[s].targetAdm].sheets.push({ tab: cfg.tabName, status: false });
          }
          continue;
        }

        var admColNum = colLetterToNumber(cfg.admCol || "B");
        var updateColNum = colLetterToNumber(cfg.updateCol || cfg.col);
        var numRows = lastRow - 4;

        // 1. Poora Admission Column aur Update Column ek hi baar mein memory mein padhein
        var admValues = sheet.getRange(5, admColNum, numRows, 1).getValues();
        var updateRange = sheet.getRange(5, updateColNum, numRows, 1);
        var updateValues = updateRange.getValues();

        // Memory mein fast lookup dictionary banayein
        var rowIndexMap = {};
        for (var r = 0; r < admValues.length; r++) {
          var cellAdm = String(admValues[r][0] || "").replace(/\s/g, "").toUpperCase();
          if (cellAdm) {
            rowIndexMap[cellAdm] = r;
          }
        }

        // 2. Sabhi students ka data memory array mein update karein (0 API calls)
        var isSheetModified = false;
        for (var s = 0; s < studentList.length; s++) {
          var stu = studentList[s];
          var rIdx = rowIndexMap[stu.targetAdm];
          if (rIdx !== undefined) {
            updateValues[rIdx][0] = stu.valueToWrite;
            isSheetModified = true;
            studentStatusMap[stu.targetAdm].sheets.push({ tab: cfg.tabName, status: true });
          } else {
            studentStatusMap[stu.targetAdm].sheets.push({ tab: cfg.tabName, status: false });
          }
        }

        // 3. Poori sheet mein sirf 1 baar setValues() se data write karein
        if (isSheetModified) {
          updateRange.setValues(updateValues);
        }

      } catch (innerErr) {
        errorLogs.push([new Date(), "Spreadsheet Access Error", cfg.sheetId + " - " + innerErr.toString()]);
        for (var s = 0; s < studentList.length; s++) {
          studentStatusMap[studentList[s].targetAdm].sheets.push({ tab: cfg.tabName, status: false });
        }
      }
    }

    // Final results taiyar karein
    var allResults = [];
    for (var s = 0; s < studentList.length; s++) {
      var stu = studentList[s];
      var info = studentStatusMap[stu.targetAdm];
      var anyUpdated = info.sheets.some(function(u) { return u.status === true; });

      if (!anyUpdated) {
        errorLogs.push([new Date(), "Admission No. " + stu.admissionNo + " not found in any sheet", JSON.stringify(stu)]);
      }

      allResults.push({
        admissionNo: stu.admissionNo,
        value: stu.monthYear,
        date: stu.date,
        updated: anyUpdated,
        sheets: info.sheets
      });
    }

    // Sabhi errors ko ek hi baar mein Log sheet mein likhein
    flushErrorLogs(errorLogs);

    var successCount = allResults.filter(function(r) { return r.updated; }).length;
    var finalSummary = {
      totalStudentsFound: studentList.length,
      totalUpdated: successCount,
      details: allResults
    };

    if (successCount > 0) {
      return response("success", finalSummary);
    }
    return response("not_found", finalSummary);

  } catch (err) {
    errorLogs.push([new Date(), "Script Error", err.toString()]);
    flushErrorLogs(errorLogs);
    return response("error", err.toString());
  }
}

// Batch Error Logging Function (Ek hi baar mein sabhi logs likhta hai)
function flushErrorLogs(errorLogs) {
  if (!errorLogs || errorLogs.length === 0) return;
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    if (!ss) {
      ss = SpreadsheetApp.openById("12jqP3qUidcvCWVK2JCb4Hi9ywgxCI3Al8gqE0faqa68");
    }
    var logSheet = ss.getSheetByName("Log");
    if (!logSheet) {
      logSheet = ss.insertSheet("Log");
      logSheet.appendRow(["Date & Time", "Reason", "Details"]);
      logSheet.getRange(1, 1, 1, 3).setFontWeight("bold").setBackground("#fce5cd");
    }
    var startRow = logSheet.getLastRow() + 1;
    logSheet.getRange(startRow, 1, errorLogs.length, 3).setValues(errorLogs);
  } catch (e) {
    Logger.log("Log Error: " + e.toString());
  }
}

function response(status, details) {
  var result = { status: status };
  if (details !== undefined) {
    result[typeof details === "string" ? "message" : "details"] = details;
  }
  return ContentService
    .createTextOutput(JSON.stringify(result))
    .setMimeType(ContentService.MimeType.JSON);
}
