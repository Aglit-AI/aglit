'use strict';

// One authenticated request per connection, with no automatic mutation replay.
// This is the existing native SDK handshake, not a new localhost HTTP API.
function control(configPath, action, fields = {}, sdkRequest, readTimeoutMs) {
  // Host serializes this fixed client for its verified guest Node transport.
  // Keep builtins inside the function so bundling cannot leave free aliases.
  const fs = require('node:fs'),net = require('node:net'),crypto = require('node:crypto');
  const boundedStatusTimeoutMs = ['status','vm-status','vm-list'].includes(action) ? readTimeoutMs : undefined;
  if (boundedStatusTimeoutMs !== undefined && (!Number.isInteger(boundedStatusTimeoutMs) ||
      boundedStatusTimeoutMs < 1 || boundedStatusTimeoutMs > 30000))
    throw Error('Invalid native read timeout budget');
  const chatInventory = action === 'chat-inventory-events';
  const chatEvents = action === 'chat-events';
  const chatHistory = action === 'chat-history';
  const remoteChatRead = action === 'remote-chat-read';
  if (remoteChatRead && (!['get','list'].includes(fields.action) ||
      !Number.isInteger(fields.limit) || fields.limit < 1 || fields.limit > 100 ||
      typeof fields.requestId !== 'string' || !/^[a-f0-9-]{36}$/.test(fields.requestId)))
    throw Error('Provide a chat read action, limit and request ID.');
  const remoteChatHistory = action === 'remote-chat-history';
  // Read-only: one pipeline record from another enrolled computer, to find the one that runs it.
  const remotePipelineRead = action === 'remote-pipeline-get';
  if (remotePipelineRead && !(typeof fields.deviceId === 'string' && /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(fields.deviceId) &&
      typeof fields.employeeId === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(fields.employeeId) &&
      typeof fields.pipelineId === 'string' && /^[a-zA-Z0-9._:-]{1,200}$/.test(fields.pipelineId) &&
      typeof fields.requestId === 'string' && /^[a-f0-9-]{36}$/.test(fields.requestId)))
    throw Error('Provide an enrolled device, its employee, a pipeline ID and a request ID.');
  if ((chatEvents || chatHistory || remoteChatHistory || (remoteChatRead && fields.action === 'get')) && ![fields.sessionId,fields.employeeId].every(value =>
    typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(value)))
    throw Error('Provide exact chat and employee IDs.');
  if (remoteChatRead && (typeof fields.employeeId !== 'string' ||
      !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(fields.employeeId))) throw Error('Provide an exact employee ID.');
  if ((remoteChatRead || remoteChatHistory) && (typeof fields.deviceId !== 'string' || !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(fields.deviceId)))
    throw Error('Provide an enrolled chat device ID.');
  if (sdkRequest && !(sdkRequest.method === 'GET' && sdkRequest.path === '/agents' ||
      sdkRequest.method === 'POST' && (sdkRequest.path === '/chats/init' || /^\/chats\/[A-Za-z0-9._-]+\/pending-message$/.test(sdkRequest.path) || /^\/agents\/[A-Za-z0-9._-]+\/tools\/execute$/.test(sdkRequest.path))))
    throw Error('Unsupported CLI SDK request');
  const stat = fs.lstatSync(configPath);
  if (!stat.isFile() || stat.isSymbolicLink() || fs.realpathSync(configPath) !== configPath || stat.nlink !== 1 || stat.size > 65536 ||
      process.platform !== 'win32' && (stat.uid !== process.getuid() || stat.mode & 0o077)) throw Error('Private native control configuration required');
  const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  if (config.version !== 1 || typeof config.endpoint !== 'string' || typeof config.token !== 'string' ||
      !config.token || config.token.length > 4096) throw Error('Native control configuration is incomplete');
  if (process.platform === 'win32') {
    if (!config.endpoint.startsWith('\\\\.\\pipe\\aglit-ai-sdk-')) throw Error('Unexpected native pipe');
  } else {
    const socket = fs.lstatSync(config.endpoint);
    if (!socket.isSocket() || socket.uid !== process.getuid()) throw Error('Native socket owner differs');
  }
  // The HTTP SDK route binds the authenticated native operator to the installed
  // employee. Generic socket tool dispatch has no operator receipt.
  if (chatEvents || chatInventory || chatHistory || remoteChatHistory || remoteChatRead || remotePipelineRead || (action === 'sdk-request' && sdkRequest?.path.endsWith('/tools/execute') &&
      sdkRequest.body?.params?.arguments?.__userInitiated === true)) {
    const endpoint = new URL(config.httpBaseUrl);
    if (!['http:', 'https:'].includes(endpoint.protocol) ||
        !['127.0.0.1', '[::1]', 'localhost'].includes(endpoint.hostname) ||
        endpoint.username || endpoint.password || endpoint.pathname !== '/' || endpoint.search || endpoint.hash)
      throw Error('The selected Desktop profile must publish a loopback SDK endpoint.');
    if (chatEvents || chatInventory) {
      const url = new URL(chatInventory ? '/chats/active' : '/chats/'+encodeURIComponent(fields.sessionId)+'/events/stream',endpoint);
      if (chatInventory && fields.attention) {
        url.searchParams.set('todoAttention','true');
        url.searchParams.set('follow','true');
      }
      if (chatEvents) url.searchParams.set('employeeId',fields.employeeId);
      return fetch(url,{headers:{accept:'text/event-stream','x-aglit-sdk-authorization':config.token},
        redirect:'error',signal:fields.signal});
    }
    let url, body;
    if (remoteChatHistory) {
      url = new URL('/system/native-workspace/request', endpoint);
      const query = {employeeId:fields.employeeId,includeToolExecutions:'false',messageLimit:String(fields.messageLimit)};
      if (fields.includeTodos) query.includeTodos = 'true';
      if (fields.messageCursor) query.messageCursor = fields.messageCursor;
      else if (fields.messageOffset !== undefined) query.messageOffset = String(fields.messageOffset);
      body = {target_device_id:fields.deviceId,operation:{operationId:'getChat',
        pathParams:{sessionId:fields.sessionId},query,stream:false}};
    } else if (remoteChatRead) {
      url = new URL('/system/native-workspace/request', endpoint);
      const args = fields.action === 'list' ? {action:'list',limit:fields.limit} : {
        action:'get',session_id:fields.sessionId,include_tool_executions:false,include_full_tool_data:false,
        ...(fields.includeTodos ? {include_todos:true} : {}),
        message_limit:fields.limit,message_cursor:fields.messageCursor,message_offset:fields.messageOffset,
      };
      body = {target_device_id:fields.deviceId, operation:{operationId:'executeAgentTool',
        pathParams:{employeeId:fields.employeeId},query:{},stream:false,
        body:{jsonrpc:'2.0',id:fields.requestId,method:'tools/call',
          params:{name:'p1_chat',arguments:{...args,employee_id:fields.employeeId,
            x_aglit_ai_tool_reason:'CLI chats '+fields.action,x_aglit_ai_risk_score:1,__userInitiated:true}},
          _meta:{source:'user',stream:false,sessionId:'hidden',conversationSessionId:'hidden',cliOwnerChatRead:true}}}};
    } else if (remotePipelineRead) {
      url = new URL('/system/native-workspace/request', endpoint);
      body = {target_device_id:fields.deviceId,operation:{operationId:'executeAgentTool',pathParams:{employeeId:fields.employeeId},query:{},stream:false,
        body:{jsonrpc:'2.0',id:fields.requestId,method:'tools/call',params:{name:'p1_pipeline',arguments:{action:'get',pipelineId:fields.pipelineId,
          x_aglit_ai_tool_reason:'Find the computer that runs this pipeline',x_aglit_ai_risk_score:1,__userInitiated:true}},
          _meta:{source:'user',stream:false,sessionId:'hidden',conversationSessionId:'hidden'}}}};
    } else if (chatHistory) {
      // The compact, employee-scoped history surface omits recorded stream frames.
      url = new URL('/chats/'+encodeURIComponent(fields.sessionId), endpoint);
      url.searchParams.set('employeeId',fields.employeeId);
      url.searchParams.set('compactHistory','true');
      url.searchParams.set('includeToolExecutions','false');
      if (fields.includeTodos) url.searchParams.set('includeTodos','true');
      url.searchParams.set('messageLimit',String(fields.messageLimit));
      if (fields.messageCursor) url.searchParams.set('messageCursor',fields.messageCursor);
      else if (fields.messageOffset !== undefined) url.searchParams.set('messageOffset',String(fields.messageOffset));
    } else {
      url = new URL(sdkRequest.path, endpoint);
      body = sdkRequest.body;
    }
    const transport = endpoint.protocol === 'https:' ? require('node:https') : require('node:http');
    return new Promise((resolve, reject) => {
      const req = transport.request(url, {
        method: chatHistory ? 'GET' : 'POST',
        signal: chatHistory || remoteChatHistory || remoteChatRead || remotePipelineRead ? fields.signal : sdkRequest.signal,
        headers: {'content-type': 'application/json', 'x-aglit-sdk-authorization': config.token},
      }, res => {
        const chunks = [];
        let size = 0;
        res.on('error', reject);
        res.on('data', chunk => {
          size += chunk.length;
          if (size > 2 * 1024 * 1024) req.destroy(Error('Native response too large'));
          else chunks.push(chunk);
        });
        res.on('end', () => {
          const status = res.statusCode;
          if ((remoteChatHistory || remoteChatRead) && [404, 405, 501].includes(status)) {
            reject(Object.assign(Error('Native workspace request unavailable'), {status,nativeWorkspaceUnavailable:true}));
            return;
          }
          const rejected = status < 200 || status >= 300;
          try {
            const result = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            if (rejected) {
              const reason = (remoteChatHistory || remoteChatRead || remotePipelineRead) && result?.reason;
              throw Object.assign(Error(result?.error?.message || result?.message ||
                'Native operator request rejected (HTTP '+status+(reason ? ': '+reason : '')+').'), {reason});
            }
            if (remotePipelineRead) {
              if (!Number.isInteger(result?.status) || typeof result.bodyBase64 !== 'string')
                throw Error('Invalid private pipeline response.');
              if (result.status < 200 || result.status >= 300)
                throw Object.assign(Error('Pipeline read rejected (HTTP '+result.status+').'), {status:result.status});
              resolve(JSON.parse(Buffer.from(result.bodyBase64,'base64').toString('utf8')));
              return;
            }
            if (remoteChatHistory || remoteChatRead) {
              if (!Number.isInteger(result?.status) || typeof result.bodyBase64 !== 'string')
                throw Error('Invalid private chat response.');
              if (result.status < 200 || result.status >= 300)
                throw Object.assign(Error('Private chat read rejected (HTTP '+result.status+').'), {status:result.status});
              resolve(JSON.parse(Buffer.from(result.bodyBase64,'base64').toString('utf8')));
              return;
            }
            resolve(result);
          } catch (error) {
            reject(rejected ? Object.assign(error, {status}) : error);
          }
        });
      });
      req.on('error', reject);
      req.end(body === undefined ? undefined : JSON.stringify(body));
    });
  }
  return new Promise((resolve, reject) => {
    const id = crypto.randomUUID();
    const socket = net.createConnection(config.endpoint);
    let buffer = '', authenticated = false, settled = false;
    // Model discovery and saves can wait for multiple provider catalogs.
    const timeoutMs = boundedStatusTimeoutMs !== undefined ? boundedStatusTimeoutMs
      // Four Windows custody checks (10s each), native handshake and fallback inspection.
      : action === 'browser-status' ? (process.platform === 'win32' ? 55000 : 12000)
      : action === 'models-list' && readTimeoutMs !== undefined ? readTimeoutMs
      // The authenticated publication read can spend 60 seconds on the device relay.
      : action === 'pipelines-cli-acceptance' ? 75_000
      // The native SSH owner can retry a 15s registration read before returning.
      // Connect also admits the device and opens its authenticated WebSocket.
      : ['vm-init','vm-start','vm-resize'].includes(action) ? (process.platform === 'darwin' ? 6 * 60 : 140) * 60000
      : ['vm-stop','vm-guest','vm-status'].includes(action) ? 4 * 60000
      : ['vm-view','vm-ssh'].includes(action) ? 75_000
      : action === 'ssh-exchange' ? 45_000
      : action === 'ssh-connect' ? 75_000
      : action === 'login' && fields.provider_id === 'email' ? 90_000
      // Windows verifies the signed archive and NTFS custody of the entire staged tree.
      : process.platform === 'win32' && ['application-prepare','application-activate','application-status','application-accept'].includes(action) ? 5 * 60000
      : ['permissions','enroll-team','register-team','enable','project-sync','enroll-client'].includes(action) ? 5 * 60000
      : ['models-list','configure','models-setup','models-test','models-login'].includes(action) ? 120000 : 30000;
    const onTimeout = () => {
      const phase = authenticated ? 'waiting for the reply' : 'waiting for the Desktop handshake';
      const guidance = authenticated ? ' Its outcome may be uncertain. Check aglit status before retrying.' : '';
      const error = Error('Native command timed out (' + action + ', ' + phase + ').' + guidance);
      if (action === 'login') error.name = 'TimeoutError';
      // A completed handshake proves this is only a stalled status reply, not an auth denial.
      if (action === 'status' && boundedStatusTimeoutMs !== undefined && authenticated)
        error.boundedStatusReadTimeout = true;
      // Only this authenticated read may be retried by publication admission.
      if (action === 'pipelines-cli-acceptance' && authenticated)
        error.authenticatedPublicationReadTimeout = true;
      finish(error);
    };
    let timeout = setTimeout(onTimeout, timeoutMs);
    const finish = (error, result) => {
      if (settled) return;
      settled = true; clearTimeout(timeout); socket.destroy();
      if (error) reject(error); else resolve(result);
    };
    socket.setEncoding('utf8');
    socket.once('connect', () => socket.write(JSON.stringify({ type: 'handshake', token: config.token }) + '\n'));
    socket.on('error', error => finish(error));
    socket.once('close', () => { if (!settled) finish(Error('Native connection closed before command acknowledgement')); });
    socket.on('data', chunk => {
      buffer += chunk;
      const responseLimit = action === 'pipelines-list' ? 8 * 1024 * 1024 :
        action === 'capture-display' ? 2 * 1024 * 1024 : sdkRequest ? 2 * 1024 * 1024 : 256 * 1024;
      if (Buffer.byteLength(buffer) > responseLimit) return finish(Error('Native response too large'));
      let newline;
      while ((newline = buffer.indexOf('\n')) >= 0) {
        let response;
        try { response = JSON.parse(buffer.slice(0, newline)); } catch { return finish(Error('Invalid native response')); }
        buffer = buffer.slice(newline + 1);
        if (!authenticated) {
          if (response.type !== 'handshake' || response.ok !== true || response.version !== 1) return finish(Error('Native authentication rejected'));
          authenticated = true;
          // Only after authentication, allow two minutes for local confirmation
          // plus time for provider setup. Sending an email code has no dialog.
          if (action === 'login' && (fields.provider_id !== 'email' || fields.code)) {
            clearTimeout(timeout);
            timeout = setTimeout(onTimeout, 210_000);
          }
          // Local permission setup is user-paced and can be cancelled in its guide.
          // Keep the handshake bounded without timing out an authenticated grant.
          if (action === 'permissions' || sdkRequest?.path.endsWith('/tools/execute')) clearTimeout(timeout);
          // A task continuation can wait for a provider's 30s first event after
          // admission. Keep the handshake deadline and allow the delivery or
          // refusal receipt to arrive on this same connection. Never replay.
          if (action === 'sdk-request' && sdkRequest?.method === 'POST' && sdkRequest.path.endsWith('/pending-message')) {
            clearTimeout(timeout);
            timeout = setTimeout(onTimeout, 75_000);
          }
          socket.write(JSON.stringify({ id, request: sdkRequest ?? { method: 'POST', path: '/computer-use/control', body: { action, ...fields } } }) + '\n');
        } else {
          if (response.id !== id) return finish(Error('Native response identity differs'));
          if (response.ok === true) return finish(null, response.result);
          const error = Error(response.error || 'Native command rejected');
          const rejection = response.modelRejection;
          if (sdkRequest?.path === '/chats/init' && rejection?.code === 'MODEL_UNAVAILABLE') {
            Object.assign(error, { code: rejection.code, status: rejection.status,
              reason: rejection.reason, availableModels: rejection.availableModels });
          }
          return finish(error);
        }
      }
    });
  });
}
module.exports = { control };
