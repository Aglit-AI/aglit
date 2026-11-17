'use strict';

function verifyWebsiteEnvironment(script, origin) {
 const consoleOrigin='https://console.'+new URL(origin).hostname;
 const match=/^window\.__AGLIT_PUBLIC_WEB_ENV__=(\{[^\r\n]*\});\r?\n?$/.exec(script);
 if(!match)throw Error('Staging website configuration has an unexpected format');
 const settings=JSON.parse(match[1]);
 if(settings.VITE_APP_HOST!==consoleOrigin||settings.VITE_PUBLIC_CHAT_BASE_URL!==consoleOrigin||
    settings.VITE_OAUTH_CALLBACK_ORIGIN!==origin||settings.VITE_PUBLIC_API_BASE_URL!=='/api'){
  throw Error('Staging website configuration does not match the Console and OAuth origins');
 }
}

module.exports={verifyWebsiteEnvironment};
