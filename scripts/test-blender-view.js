const http = require('http');

const AGENT_ID = 'root-agent';
const SESSION_ID = 'perf-test-session-' + Date.now();
const PORT = 49117;

const payload = {
  jsonrpc: '2.0',
  id: 1,
  method: 'tools/execute',
  params: {
    name: 'p1_desktop_window',
    arguments: {
      action: 'view',
      appId: 'org.blenderfoundation.blender',
      x_aglit_ai_tool_reason: 'Performance verification test'
    }
  },
  context: {
    sessionId: SESSION_ID,
    agentId: AGENT_ID
  },
  _meta: {
    sessionId: SESSION_ID,
    conversationSessionId: SESSION_ID
  }
};

const postData = JSON.stringify(payload);

const options = {
  hostname: 'localhost',
  port: PORT,
  path: `/agents/${AGENT_ID}/tools/execute`,
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(postData)
  }
};

console.log(`Testing p1_desktop_window (view) on Blender (Session: ${SESSION_ID})...`);
const start = performance.now();

const req = http.request(options, (res) => {
  let data = '';
  res.on('data', (chunk) => { data += chunk; });
  res.on('end', () => {
    const end = performance.now();
    const duration = (end - start).toFixed(2);
    console.log(`Request completed in ${duration}ms`);
    
    if (res.statusCode >= 200 && res.statusCode < 300) {
      try {
        const response = JSON.parse(data);
        if (response.error) {
          console.error('Tool Error:', JSON.stringify(response.error, null, 2));
        } else {
          console.log('Tool Success!');
          // Log summary of results
          if (response.result && response.result.content) {
             const textContent = response.result.content.find(c => c.type === 'text')?.text;
             if (textContent) {
               try {
                 const resultData = JSON.parse(textContent);
                 console.log(`Captured ${resultData.windows.length} windows.`);
                 if (resultData.windows.length > 0) {
                   const win = resultData.windows[0];
                   console.log(`Window: ${win.title} (ID: ${win.windowId})`);
                   console.log(`Screenshot: ${win.screenshotPath}`);
                   console.log(`Vision Elements: ${win.vision ? win.vision.elementCount : 'N/A'}`);
                 }
               } catch (e) {
                 console.log('Raw content:', textContent.substring(0, 200) + '...');
               }
             }
          }
        }
      } catch (e) {
        console.error('Failed to parse response:', e);
        console.log('Raw response:', data);
      }
    } else {
      console.error(`HTTP Error: ${res.statusCode}`);
      console.log('Body:', data);
    }
  });
});

req.on('error', (e) => {
  console.error(`Problem with request: ${e.message}`);
});

req.write(postData);
req.end();
