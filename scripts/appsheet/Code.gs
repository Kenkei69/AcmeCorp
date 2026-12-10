/**
 * AcmeCorp → Google Sheets → AppSheet (bound Apps Script).
 * Open the workbook used by AppSheet, then Extensions > Apps Script.
 * Paste this file. Run configureAcmeCorp first after setting SOURCE_URL below.
 * Authorize the requested Sheets and external-request scopes in Google.
 * Run syncAcmeCorp manually and verify the Invoices tab before installing
 * the five-minute refresh with installAcmeCorpTrigger.
 */
const SOURCE_URL = ''; // Public HTTPS origin of the running Sepolia Node API.
const CHAIN_ID = 11155111;
const MANDATE_CONTRACT = '0x5215246efee31ad3ef5ae50e3e18b001c367312c';
const EXPLORER_TX = 'https://sepolia.etherscan.io/tx/';
const HASH = /^0x[\da-f]{64}$/i;
const ADDRESS = /^0x[\da-f]{40}$/i;

function configureAcmeCorp() {
  const url = SOURCE_URL.trim().replace(/\/$/, '');
  if (!/^https:\/\/[a-z0-9.-]+(?::\d+)?$/i.test(url)) {
    throw new Error('Set SOURCE_URL to the HTTPS origin of the running AcmeCorp API.');
  }
  const spreadsheet = SpreadsheetApp.getActiveSpreadsheet();
  if (!spreadsheet) throw new Error('Bind this script to the AppSheet source workbook.');
  PropertiesService.getScriptProperties().setProperties({
    ACMECORP_SOURCE_URL: url,
    ACMECORP_SPREADSHEET_ID: spreadsheet.getId(),
  });
}

function syncAcmeCorp() {
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const props = PropertiesService.getScriptProperties();
    const source = props.getProperty('ACMECORP_SOURCE_URL');
    const id = props.getProperty('ACMECORP_SPREADSHEET_ID');
    if (!source || !id) throw new Error('Run configureAcmeCorp first.');
    const config = getAcmeJson_(source + '/api/contracts');
    if (Number(config.network?.chainId) !== CHAIN_ID ||
        String(config.contracts?.SmartMandate?.address).toLowerCase() !== MANDATE_CONTRACT) {
      throw new Error('The API does not match the AppSheet workbook’s Sepolia deployment.');
    }
    const data = getAcmeJson_(source + '/api/invoices');
    if (!Array.isArray(data.invoices) || !Array.isArray(data.mandates)) {
      throw new Error('Invalid AcmeCorp invoice payload.');
    }

    const workbook = SpreadsheetApp.openById(id);
    const mandates = data.mandates.map(m => {
      if (!HASH.test(m.mandateId) || ![m.subscriber,m.merchant,m.token].every(a=>ADDRESS.test(a)) ||
          !['ACTIVE','REVOKED','COMPLETED'].includes(m.status)) throw new Error('Invalid mandate.');
      const tx = HASH.test(m.registeredTxHash) ? m.registeredTxHash : '';
      return {MandateID:m.mandateId, SubscriberAddress:m.subscriber, MerchantPayoutAddress:m.merchant,
        TokenAddress:m.token, AmountDEMO:demoAmount_(m.amount), AmountBaseUnits:String(m.amount),
        IntervalSeconds:m.interval, MaxPayments:m.maxCharges, MaximumDEMO:demoAmount_(m.amount)*m.maxCharges,
        FirstDueAtUTC:utc_(m.firstDueTime), ExpiresAtUTC:utc_(m.expiry), StatusAtExport:m.status,
        RegisteredBlock:m.registeredBlock ?? '', RegistrationTxHash:tx, RegistrationURL:tx ? EXPLORER_TX+tx : '', ChainID:CHAIN_ID};
    });
    const known = new Set(mandates.map(m=>m.MandateID));
    const invoices = data.invoices.map(i => {
      if (!known.has(i.mandateId) || !Number.isSafeInteger(i.billingPeriod) || i.billingPeriod < 0 ||
          i.invoiceKey !== i.mandateId + ':' + i.billingPeriod ||
          !['PENDING','OPEN','MISSED','SETTLED'].includes(i.state)) throw new Error('Invalid invoice.');
      const tx = HASH.test(i.txHash) ? i.txHash : '';
      if (i.state === 'SETTLED' && (!tx || !i.settledAt)) throw new Error('Incomplete settled invoice receipt.');
      return {InvoiceID:i.invoiceKey, MandateID:i.mandateId, BillingPeriod:i.billingPeriod,
        AmountDEMO:demoAmount_(i.amount), Status:i.state, WindowStartUTC:utc_(i.dueTime),
        WindowEndUTC:utc_(i.windowEnd), SettledAtUTC:utc_(i.settledAt), ExplorerURL:tx ? EXPLORER_TX+tx : '',
        TransactionHash:tx, AmountBaseUnits:String(i.amount), LatestAttemptStatus:
          /^[A-Z_]+$/.test(i.latestAttempt?.state ?? '') ? i.latestAttempt.state : '',
        LatestAttemptAtUTC:utc_(i.latestAttempt?.timestamp)};
    });
    const mandatePlan = planAcmeUpsert_(workbook, 'Mandates', 'MandateID', mandates);
    const invoicePlan = planAcmeUpsert_(workbook, 'Invoices', 'InvoiceID', invoices);
    for (const plan of [mandatePlan, invoicePlan]) {
      for (const [row, values] of plan.updates) {
        const range = plan.sheet.getRange(row, 1, 1, values.length);
        range.setNumberFormats([plan.formats]);
        range.setValues([values]);
      }
    }
    SpreadsheetApp.flush();
    console.log('Updated %s mandate and %s invoice rows.', mandatePlan.updates.length, invoicePlan.updates.length);
  } finally {
    lock.releaseLock();
  }
}

function installAcmeCorpTrigger() {
  syncAcmeCorp();
  if (!ScriptApp.getProjectTriggers().some(t=>t.getHandlerFunction() === 'syncAcmeCorp')) {
    ScriptApp.newTrigger('syncAcmeCorp').timeBased().everyMinutes(5).create();
  }
}

function getAcmeJson_(url) {
  const response = UrlFetchApp.fetch(url, {
    followRedirects:false, muteHttpExceptions:true,
    headers:{Accept:'application/json', 'ngrok-skip-browser-warning':'acmecorp-sync'},
  });
  if (response.getResponseCode() !== 200) throw new Error('AcmeCorp API returned HTTP '+response.getResponseCode()+'.');
  return JSON.parse(response.getContentText());
}

function utc_(seconds) {
  if (seconds === null || seconds === undefined || seconds === 0) return '';
  if (!Number.isSafeInteger(seconds) || seconds < 0) throw new Error('Invalid Unix timestamp.');
  return new Date(seconds * 1000).toISOString().replace('.000Z','Z');
}

function demoAmount_(base) {
  if (typeof base !== 'string' || !/^\d+$/.test(base)) throw new Error('Invalid token amount.');
  return Number(base)/1e18;
}

function planAcmeUpsert_(workbook, sheetName, key, records) {
  const sheet = workbook.getSheetByName(sheetName);
  if (!sheet) throw new Error('Missing sheet: '+sheetName);
  const range = sheet.getDataRange();
  const [headers, ...rows] = range.getValues();
  const formats = range.getNumberFormats()[1] ?? headers.map(()=> 'General');
  const keyIndex = headers.indexOf(key);
  if (keyIndex === -1 || headers.some(h=>!h) || new Set(headers).size !== headers.length) {
    throw new Error('Invalid headers in '+sheetName);
  }
  for (const [j,h] of headers.entries()) if (/ID$|Address$|Hash$|BaseUnits$|UTC$/.test(h) && h !== 'ChainID') formats[j] = '@';
  const rowById = new Map();
  rows.forEach((row, i)=>{
    const value = row[keyIndex];
    if (value === '') return;
    if (rowById.has(value)) throw new Error('Duplicate existing key in '+sheetName);
    rowById.set(value,{row:i+2,values:row});
  });
  const incoming = new Set();
  const updates = [];
  let nextRow = rows.length+2;
  for (const record of records) {
    const id = record[key];
    if (incoming.has(id)) throw new Error('Duplicate API key in '+sheetName);
    incoming.add(id);
    const old = rowById.get(id);
    if (sheetName === 'Invoices' && old?.values[headers.indexOf('Status')] === 'SETTLED' &&
        record.Status !== 'SETTLED') continue;
    const values = headers.map((header,i)=>Object.prototype.hasOwnProperty.call(record,header)
      ? record[header] : old?.values[i] ?? '');
    if (!old || !values.every((value,i)=>value === old.values[i])) updates.push([old?.row ?? nextRow++,values]);
  }
  return {sheet,updates,formats};
}
