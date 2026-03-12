#!/usr/bin/env node

import fs from 'fs';
import os from 'os';
import path from 'path';

const MANAGEMENT_API_BASE = 'https://app.aglit.ai/api/users';
const REQUIRED_WORKSPACE_SCOPES = [
  'https://www.googleapis.com/auth/drive',
  'https://www.googleapis.com/auth/documents',
  'https://www.googleapis.com/auth/spreadsheets',
  'https://www.googleapis.com/auth/presentations',
];

const USER_DATA_PATHS = [
  path.join(os.homedir(), 'Library/Application Support/Aglit AI (Dev)/oauth.json'),
  path.join(os.homedir(), 'Library/Application Support/Aglit AI/oauth.json'),
];

const nowTag = new Date().toISOString().replace(/[:.]/g, '-');
const testToken = `aglit-api-smoke-${nowTag}`;

function readJson(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8');
  return JSON.parse(raw);
}

function getActiveGoogleSession() {
  for (const filePath of USER_DATA_PATHS) {
    if (!fs.existsSync(filePath)) continue;
    const parsed = readJson(filePath);
    const sessions = Object.values(parsed?.sessions?.userSessions || {});
    const active = sessions
      .filter(session => session?.session?.isActive && session?.user?.provider === 'google')
      .sort(
        (a, b) =>
          new Date(b.session?.lastActivity || 0).getTime() -
          new Date(a.session?.lastActivity || 0).getTime()
      )[0];
    if (active) {
      return { filePath, session: active };
    }
  }
  return null;
}

async function refreshAccessToken(refreshToken, userEmail) {
  const response = await fetch(`${MANAGEMENT_API_BASE}/refresh-token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      refreshToken,
      provider: 'google',
      userEmail,
    }),
  });
  const text = await response.text();
  let payload = {};
  try {
    payload = JSON.parse(text);
  } catch {
    payload = { raw: text };
  }
  if (!response.ok || !payload?.accessToken) {
    throw new Error(
      `refresh-token failed: status=${response.status} payload=${JSON.stringify(payload).slice(0, 300)}`
    );
  }
  return payload.accessToken;
}

async function googleRequest(accessToken, method, url, body, extraHeaders = {}) {
  const headers = {
    Authorization: `Bearer ${accessToken}`,
    ...extraHeaders,
  };
  if (body !== undefined && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }
  const response = await fetch(url, {
    method,
    headers,
    body:
      body === undefined
        ? undefined
        : headers['Content-Type']?.includes('application/json')
          ? JSON.stringify(body)
          : body,
  });
  const text = await response.text();
  let payload = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    payload = null;
  }
  return {
    ok: response.ok,
    status: response.status,
    text,
    payload,
    headers: Object.fromEntries(response.headers.entries()),
  };
}

function summarizeGoogleError(result) {
  const error =
    result?.payload?.error ||
    result?.payload ||
    (result?.text ? result.text.slice(0, 300) : 'unknown_error');
  return typeof error === 'string' ? error : JSON.stringify(error).slice(0, 300);
}

async function run() {
  const cleanupIds = [];
  const summary = {
    timestamp: new Date().toISOString(),
    tokenSource: null,
    account: null,
    hasRequiredScopes: false,
    scopes: [],
    tests: {},
    cleanup: {},
  };

  const active = getActiveGoogleSession();
  if (!active) {
    throw new Error('No active Google OAuth session found in userData oauth.json');
  }

  const session = active.session;
  const refreshToken = session?.tokens?.refreshToken;
  summary.tokenSource = active.filePath;
  summary.account = session?.user?.email || '';

  let accessToken = null;
  let tokenAcquisition = 'none';
  let refreshError = '';

  if (refreshToken) {
    try {
      accessToken = await refreshAccessToken(refreshToken, summary.account);
      tokenAcquisition = 'refresh_token';
    } catch (error) {
      refreshError = String(error);
    }
  }

  if (!accessToken && session?.tokens?.accessToken) {
    accessToken = session.tokens.accessToken;
    tokenAcquisition = 'stored_access_token';
  }

  if (!accessToken) {
    throw new Error(
      `No usable Google access token. refreshError=${refreshError || 'none'}`
    );
  }
  summary.tokenAcquisition = tokenAcquisition;
  summary.refreshError = refreshError;

  const tokenInfo = await googleRequest(
    accessToken,
    'GET',
    `https://www.googleapis.com/oauth2/v1/tokeninfo?access_token=${encodeURIComponent(accessToken)}`
  );
  const scopeString = tokenInfo?.payload?.scope || '';
  summary.tokenInfoStatus = tokenInfo.status;
  if (!tokenInfo.ok) {
    summary.tokenInfoError = summarizeGoogleError(tokenInfo);
    summary.overallStatus = 'failed';
    console.log(JSON.stringify(summary, null, 2));
    process.exitCode = 1;
    return;
  }
  const scopeSet = new Set(String(scopeString).split(/\s+/).filter(Boolean));
  summary.scopes = Array.from(scopeSet).sort();
  summary.hasRequiredScopes = REQUIRED_WORKSPACE_SCOPES.every(scope => scopeSet.has(scope));

  const recordResult = (name, status, data = {}) => {
    summary.tests[name] = { status, ...data };
  };

  try {
    const createDoc = await googleRequest(
      accessToken,
      'POST',
      'https://docs.googleapis.com/v1/documents',
      { title: `Aglit API Smoke Doc ${nowTag}` }
    );
    if (!createDoc.ok) {
      recordResult('docs_crud', 'failed', {
        step: 'create_document',
        statusCode: createDoc.status,
        error: summarizeGoogleError(createDoc),
      });
    } else {
      const docId = createDoc.payload?.documentId;
      cleanupIds.push(docId);
      const bodyText = `Docs API smoke body ${testToken}`;
      const updateDoc = await googleRequest(
        accessToken,
        'POST',
        `https://docs.googleapis.com/v1/documents/${encodeURIComponent(docId)}:batchUpdate`,
        {
          requests: [
            {
              insertText: {
                location: { index: 1 },
                text: bodyText,
              },
            },
          ],
        }
      );
      if (!updateDoc.ok) {
        recordResult('docs_crud', 'failed', {
          step: 'batch_update',
          statusCode: updateDoc.status,
          error: summarizeGoogleError(updateDoc),
          docId,
        });
      } else {
        const readDoc = await googleRequest(
          accessToken,
          'GET',
          `https://docs.googleapis.com/v1/documents/${encodeURIComponent(docId)}`
        );
        const readBody = JSON.stringify(readDoc.payload || {});
        const bodyVerified = readDoc.ok && readBody.includes(bodyText);
        const exportDoc = await googleRequest(
          accessToken,
          'GET',
          `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(docId)}/export?mimeType=${encodeURIComponent('application/vnd.openxmlformats-officedocument.wordprocessingml.document')}`
        );
        recordResult('docs_crud', bodyVerified && exportDoc.ok ? 'passed' : 'partial', {
          docId,
          readStatus: readDoc.status,
          updateStatus: updateDoc.status,
          bodyVerified,
          exportStatus: exportDoc.status,
          exportedBytes: exportDoc.text?.length || 0,
          exportContentType: exportDoc.headers['content-type'] || '',
          exportError: exportDoc.ok ? '' : summarizeGoogleError(exportDoc),
        });
      }
    }
  } catch (error) {
    recordResult('docs_crud', 'failed', { error: String(error) });
  }

  try {
    const createSheet = await googleRequest(
      accessToken,
      'POST',
      'https://sheets.googleapis.com/v4/spreadsheets',
      { properties: { title: `Aglit API Smoke Sheet ${nowTag}` } }
    );
    if (!createSheet.ok) {
      recordResult('sheets_crud', 'failed', {
        step: 'create_spreadsheet',
        statusCode: createSheet.status,
        error: summarizeGoogleError(createSheet),
      });
    } else {
      const spreadsheetId = createSheet.payload?.spreadsheetId;
      cleanupIds.push(spreadsheetId);
      const values = [
        ['case', 'status'],
        [testToken, 'ok'],
      ];
      const updateValues = await googleRequest(
        accessToken,
        'PUT',
        `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/A1:B2?valueInputOption=USER_ENTERED`,
        { values }
      );
      const getValues = await googleRequest(
        accessToken,
        'GET',
        `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/A1:B2`
      );
      const gotValues = getValues.payload?.values || [];
      const valueVerified = JSON.stringify(gotValues).includes(testToken);
      recordResult('sheets_crud', updateValues.ok && valueVerified ? 'passed' : 'partial', {
        spreadsheetId,
        updateStatus: updateValues.status,
        readStatus: getValues.status,
        valueVerified,
        readValues: gotValues,
      });
    }
  } catch (error) {
    recordResult('sheets_crud', 'failed', { error: String(error) });
  }

  try {
    const createSlide = await googleRequest(
      accessToken,
      'POST',
      'https://slides.googleapis.com/v1/presentations',
      { title: `Aglit API Smoke Slides ${nowTag}` }
    );
    if (!createSlide.ok) {
      recordResult('slides_crud', 'failed', {
        step: 'create_presentation',
        statusCode: createSlide.status,
        error: summarizeGoogleError(createSlide),
      });
    } else {
      const presentationId = createSlide.payload?.presentationId;
      cleanupIds.push(presentationId);
      const slideId = `slide_${Date.now()}`;
      const shapeId = `shape_${Date.now()}`;
      const slideText = `Slides API smoke ${testToken}`;
      const updateSlide = await googleRequest(
        accessToken,
        'POST',
        `https://slides.googleapis.com/v1/presentations/${encodeURIComponent(presentationId)}:batchUpdate`,
        {
          requests: [
            {
              createSlide: {
                objectId: slideId,
                slideLayoutReference: { predefinedLayout: 'BLANK' },
              },
            },
            {
              createShape: {
                objectId: shapeId,
                shapeType: 'TEXT_BOX',
                elementProperties: {
                  pageObjectId: slideId,
                  size: {
                    height: { magnitude: 220, unit: 'PT' },
                    width: { magnitude: 500, unit: 'PT' },
                  },
                  transform: {
                    scaleX: 1,
                    scaleY: 1,
                    translateX: 60,
                    translateY: 80,
                    unit: 'PT',
                  },
                },
              },
            },
            {
              insertText: {
                objectId: shapeId,
                insertionIndex: 0,
                text: slideText,
              },
            },
          ],
        }
      );
      const readSlide = await googleRequest(
        accessToken,
        'GET',
        `https://slides.googleapis.com/v1/presentations/${encodeURIComponent(presentationId)}`
      );
      const slideVerified = JSON.stringify(readSlide.payload || {}).includes(slideText);
      recordResult('slides_crud', updateSlide.ok && slideVerified ? 'passed' : 'partial', {
        presentationId,
        updateStatus: updateSlide.status,
        readStatus: readSlide.status,
        slideVerified,
      });
    }
  } catch (error) {
    recordResult('slides_crud', 'failed', { error: String(error) });
  }

  try {
    const localText = `Uploaded from API smoke ${testToken}\n`;
    const boundary = `aglit-boundary-${Date.now()}`;
    const multipartBody =
      `--${boundary}\r\n` +
      'Content-Type: application/json; charset=UTF-8\r\n\r\n' +
      JSON.stringify({
        name: `Aglit API Upload ${nowTag}.txt`,
        mimeType: 'application/vnd.google-apps.document',
      }) +
      `\r\n--${boundary}\r\n` +
      'Content-Type: text/plain\r\n\r\n' +
      localText +
      `\r\n--${boundary}--`;

    const upload = await googleRequest(
      accessToken,
      'POST',
      'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart',
      multipartBody,
      { 'Content-Type': `multipart/related; boundary=${boundary}` }
    );
    if (!upload.ok) {
      recordResult('drive_upload_edit_download', 'failed', {
        step: 'upload_multipart_convert',
        statusCode: upload.status,
        error: summarizeGoogleError(upload),
      });
    } else {
      const fileId = upload.payload?.id;
      cleanupIds.push(fileId);
      const appendText = `Appended via Docs API ${testToken}`;
      const updateUploadedDoc = await googleRequest(
        accessToken,
        'POST',
        `https://docs.googleapis.com/v1/documents/${encodeURIComponent(fileId)}:batchUpdate`,
        {
          requests: [
            {
              insertText: {
                location: { index: 1 },
                text: appendText,
              },
            },
          ],
        }
      );
      const exportUploadedDoc = await googleRequest(
        accessToken,
        'GET',
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}/export?mimeType=${encodeURIComponent('application/vnd.openxmlformats-officedocument.wordprocessingml.document')}`
      );
      recordResult(
        'drive_upload_edit_download',
        updateUploadedDoc.ok && exportUploadedDoc.ok ? 'passed' : 'partial',
        {
          fileId,
          updateStatus: updateUploadedDoc.status,
          exportStatus: exportUploadedDoc.status,
          exportedBytes: exportUploadedDoc.text?.length || 0,
          exportError: exportUploadedDoc.ok ? '' : summarizeGoogleError(exportUploadedDoc),
        }
      );
    }
  } catch (error) {
    recordResult('drive_upload_edit_download', 'failed', { error: String(error) });
  }

  for (const fileId of cleanupIds.filter(Boolean)) {
    try {
      const deleted = await googleRequest(
        accessToken,
        'DELETE',
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}`
      );
      summary.cleanup[fileId] = deleted.ok ? 'deleted' : `delete_failed_${deleted.status}`;
    } catch (error) {
      summary.cleanup[fileId] = `delete_error_${String(error)}`;
    }
  }

  const testStatuses = Object.values(summary.tests).map(test => test?.status);
  summary.overallStatus = testStatuses.every(status => status === 'passed') ? 'passed' : 'failed';
  console.log(JSON.stringify(summary, null, 2));

  if (summary.overallStatus !== 'passed') {
    process.exitCode = 1;
  }
}

run().catch(error => {
  console.error(
    JSON.stringify(
      {
        overallStatus: 'failed',
        error: String(error),
      },
      null,
      2
    )
  );
  process.exitCode = 1;
});
