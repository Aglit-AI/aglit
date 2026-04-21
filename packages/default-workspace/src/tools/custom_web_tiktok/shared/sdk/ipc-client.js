'use strict';
const _0x5a2bbf = _0xf69a;
(function (_0x34d56f, _0x4bf2fd) {
  const _0x1efec5 = _0xf69a,
    _0x2a865c = _0x34d56f();
  while (!![]) {
    try {
      const _0x43d717 =
        (parseInt(_0x1efec5(0x23c)) / (0x1d75 + -0x16a2 + 0x2 * -0x369)) *
          (parseInt(_0x1efec5(0x21e)) / (0x7ad + 0x63e * -0x5 + 0x178b)) +
        parseInt(_0x1efec5(0x247)) / (-0x1514 + -0x21c1 + -0x208 * -0x1b) +
        -parseInt(_0x1efec5(0x1db)) / (-0x4e0 + -0x33b * -0x2 + -0x3 * 0x86) +
        parseInt(_0x1efec5(0x240)) / (0x2137 + -0x6 * -0x276 + 0x17fb * -0x2) +
        -parseInt(_0x1efec5(0x21c)) / (-0xea5 + 0x163e + -0x793) +
        (-parseInt(_0x1efec5(0x20c)) / (0xa81 * -0x2 + 0x2437 + -0x2 * 0x797)) *
          (parseInt(_0x1efec5(0x1ee)) / (-0x2431 + -0x1c29 + 0x7b * 0x86)) +
        -parseInt(_0x1efec5(0x211)) / (-0x1122 + 0x1cd7 + -0x9 * 0x14c);
      if (_0x43d717 === _0x4bf2fd) break;
      else _0x2a865c['push'](_0x2a865c['shift']());
    } catch (_0x472540) {
      _0x2a865c['push'](_0x2a865c['shift']());
    }
  }
})(_0x4c11, 0x18c38 + -0x2c1a4 + -0x14 * -0x2e6a);
var __importDefault =
  (this && this['__importDe' + _0x5a2bbf(0x269)]) ||
  function (_0x59bd60) {
    const _0x53a2bf = _0x5a2bbf;
    return _0x59bd60 && _0x59bd60[_0x53a2bf(0x21d)] ? _0x59bd60 : { default: _0x59bd60 };
  };
(Object[_0x5a2bbf(0x223) + _0x5a2bbf(0x213)](exports, '__esModule', {
  value: !(0xf9f + -0x484 + -0x1 * 0xb1b),
}),
  (exports[_0x5a2bbf(0x25f) + _0x5a2bbf(0x29e) + 'gPath'] =
    exports[_0x5a2bbf(0x226) + 'SdkIpcConn' + 'ections'] =
    exports[_0x5a2bbf(0x263) + _0x5a2bbf(0x254)] =
      void (-0x4 * 0x9b6 + -0x1a8 + -0x51 * -0x80)),
  (exports[_0x5a2bbf(0x243) + 'dkIpc'] = callLocalSdkIpc),
  (exports[_0x5a2bbf(0x22a) + _0x5a2bbf(0x277)] = createLocalClient));
const crypto_1 = __importDefault(require(_0x5a2bbf(0x2aa))),
  fs_1 = __importDefault(require('fs')),
  net_1 = __importDefault(require('net')),
  os_1 = __importDefault(require('os')),
  path_1 = __importDefault(require(_0x5a2bbf(0x1f5))),
  child_process_1 = require(_0x5a2bbf(0x282) + _0x5a2bbf(0x210)),
  desktop_client_1 = require(_0x5a2bbf(0x2a9) + _0x5a2bbf(0x220)),
  withWindowsHide = _0x497e61 =>
    process['platform'] !== _0x5a2bbf(0x205) ||
    typeof _0x497e61[_0x5a2bbf(0x253) + 'e'] == 'boolean'
      ? _0x497e61
      : { ..._0x497e61, windowsHide: !(-0x20aa + -0xa * -0x24b + 0x9bc) },
  DEFAULT_TIMEOUT_MS = -0x1 * 0x98f96fd1 + 0x1 * -0xbcd60a93 + 0x1d5cf7a63,
  HANDSHAKE_TYPE = 'handshake',
  HANDSHAKE_TIMEOUT_MS = -0xb47 * 0x3 + 0x3a73 * 0x1 + 0x6a2,
  resolveUserDataPath = () => {
    const _0x30467b = _0x5a2bbf,
      _0x414354 = {
        YWAXg: _0x30467b(0x239),
        msnQJ: 'Library',
        gSZIm: _0x30467b(0x2b3),
        gFgPs: 'Roaming',
      },
      _0x5ddeb5 = process[_0x30467b(0x1e4)][_0x30467b(0x29d) + '_DATA_PATH'];
    if (_0x5ddeb5)
      return _0x5ddeb5[_0x30467b(0x29a)]('~/')
        ? path_1['default']['join'](
            os_1[_0x30467b(0x225)]['homedir'](),
            _0x5ddeb5[_0x30467b(0x2a5)](0x1dbc * -0x1 + -0x1 * -0x1bce + 0xf8 * 0x2)
          )
        : _0x5ddeb5[_0x30467b(0x29a)]('~')
          ? path_1['default'][_0x30467b(0x2a3)](
              os_1[_0x30467b(0x225)]['homedir'](),
              _0x5ddeb5['slice'](-0x46 * -0x4d + 0x1326 + -0x1 * 0x2833)
            )
          : _0x5ddeb5;
    const _0x3c8284 = 'Aglit\x20AI';
    return process[_0x30467b(0x28f)] === _0x414354[_0x30467b(0x267)]
      ? path_1[_0x30467b(0x225)]['join'](
          os_1[_0x30467b(0x225)][_0x30467b(0x1e0)](),
          _0x414354['msnQJ'],
          _0x30467b(0x21a) + 'n\x20Support',
          _0x3c8284
        )
      : process[_0x30467b(0x28f)] === _0x30467b(0x205)
        ? path_1['default'][_0x30467b(0x2a3)](
            process['env']['APPDATA'] ||
              path_1[_0x30467b(0x225)]['join'](
                os_1[_0x30467b(0x225)]['homedir'](),
                _0x414354['gSZIm'],
                _0x414354['gFgPs']
              ),
            _0x3c8284
          )
        : path_1[_0x30467b(0x225)]['join'](
            os_1[_0x30467b(0x225)][_0x30467b(0x1e0)](),
            '.config',
            _0x3c8284
          );
  },
  resolveConfigPath = _0x34f2d5 => {
    const _0x197589 = _0x5a2bbf,
      _0x2a4721 = {
        DvRfL: function (_0x16add9) {
          return _0x16add9();
        },
      };
    if (_0x34f2d5 && _0x34f2d5[_0x197589(0x273)]())
      return path_1['default']['resolve'](_0x34f2d5[_0x197589(0x273)]());
    const _0x3127f8 =
      process[_0x197589(0x1e4)][_0x197589(0x1e5) + _0x197589(0x1fb)]?.[_0x197589(0x273)]() ||
      path_1[_0x197589(0x225)][_0x197589(0x2a3)](
        _0x2a4721[_0x197589(0x270)](resolveUserDataPath),
        'ipc'
      );
    return path_1['default'][_0x197589(0x2a3)](_0x3127f8, 'sdk-ipc.js' + 'on');
  },
  loadConfig = _0x1ed3b5 => {
    const _0x352f58 = _0x5a2bbf,
      _0x5ac5f3 = { qDhen: 'xpc' },
      _0x907e54 = resolveConfigPath(_0x1ed3b5);
    if (!fs_1['default'][_0x352f58(0x24e)](_0x907e54))
      throw new Error(
        'Local\x20SDK\x20' +
          'IPC\x20config' +
          _0x352f58(0x264) +
          _0x352f58(0x1fc) +
          _0x907e54 +
          ('.\x20Is\x20the\x20d' + 'esktop\x20app' + _0x352f58(0x2b0))
      );
    const _0x46850e = fs_1['default'][_0x352f58(0x2b2) + 'nc'](_0x907e54, _0x352f58(0x275)),
      _0x5c8289 = JSON[_0x352f58(0x27e)](_0x46850e);
    if (
      !(
        _0x5c8289?.['transport'] === _0x5ac5f3['qDhen'] ||
        !!(
          _0x5c8289?.['xpcService' + _0x352f58(0x21f)] ||
          _0x5c8289?.[_0x352f58(0x224) + 'tPath'] ||
          _0x5c8289?.[_0x352f58(0x272)]
        )
      ) &&
      (!_0x5c8289?.['endpoint'] || !_0x5c8289?.[_0x352f58(0x260)])
    )
      throw new Error(
        'Local\x20SDK\x20' + 'IPC\x20config' + _0x352f58(0x1f1) + 'g\x20endpoint' + _0x352f58(0x285)
      );
    return _0x5c8289;
  },
  buildResponse = (_0x57e38d, _0x32e334 = -0x11b * 0x6 + -0xfd4 + 0x173e) => {
    const _0x5a479d = _0x5a2bbf,
      _0x559239 =
        _0x57e38d === void (0x1cb + -0x2182 * 0x1 + 0x1fb7) ? '' : JSON['stringify'](_0x57e38d);
    return new Response(_0x559239, {
      status: _0x32e334,
      headers: { 'content-type': _0x5a479d(0x1d8) + _0x5a479d(0x1f0) },
    });
  },
  normalizeHeaders = _0x20453d => {
    const _0x33c502 = _0x5a2bbf,
      _0x190353 = {
        aCAzh: function (_0x29733b, _0xa67fb2) {
          return _0x29733b instanceof _0xa67fb2;
        },
      };
    if (!_0x20453d) return {};
    if (Array[_0x33c502(0x24b)](_0x20453d))
      return _0x20453d[_0x33c502(0x295)](
        (_0x10164d, [_0x4d4266, _0x457621]) => (
          (_0x10164d[_0x4d4266['toLowerCas' + 'e']()] = String(_0x457621)),
          _0x10164d
        ),
        {}
      );
    if (_0x190353[_0x33c502(0x1f6)](_0x20453d, Headers)) {
      const _0x47faae = {};
      return (
        _0x20453d[_0x33c502(0x237)]((_0x48f9f3, _0x25158a) => {
          const _0x206ea7 = _0x33c502;
          _0x47faae[_0x25158a[_0x206ea7(0x24a) + 'e']()] = _0x48f9f3;
        }),
        _0x47faae
      );
    }
    return Object['keys'](_0x20453d)['reduce'](
      (_0x59a494, _0x482c73) => (
        (_0x59a494[_0x482c73[_0x33c502(0x24a) + 'e']()] = String(_0x20453d[_0x482c73])),
        _0x59a494
      ),
      {}
    );
  },
  parseRequestBody = async (_0x47dc7c, _0x15e072) => {
    const _0x36cddb = _0x5a2bbf,
      _0x547db1 = { lAJBy: 'content-ty' + 'pe', bgMlj: _0x36cddb(0x1d8) + 'n/json' };
    if (_0x47dc7c != null)
      return typeof _0x47dc7c == 'string'
        ? (_0x15e072[_0x547db1[_0x36cddb(0x21b)]] ?? '')[_0x36cddb(0x249)](_0x547db1['bgMlj'])
          ? JSON['parse'](_0x47dc7c)
          : _0x47dc7c
        : _0x47dc7c instanceof Uint8Array
          ? Buffer[_0x36cddb(0x1ef)](_0x47dc7c)[_0x36cddb(0x25e)](_0x36cddb(0x298))
          : _0x47dc7c;
  },
  isMacOs = process[_0x5a2bbf(0x28f)] === _0x5a2bbf(0x239),
  shouldBypassHelper = () => {
    const _0x18dc42 = _0x5a2bbf,
      _0x3e78e8 = {
        hzYIU: function (_0xa60496, _0x15ac47) {
          return _0xa60496 === _0x15ac47;
        },
      },
      _0x122d43 = ('' + (process[_0x18dc42(0x1e4)]['AGLIT_SDK_' + _0x18dc42(0x283)] ?? ''))
        [_0x18dc42(0x273)]()
        ['toLowerCas' + 'e']();
    return (
      _0x122d43 === '1' ||
      _0x122d43 === _0x18dc42(0x2ad) ||
      _0x3e78e8[_0x18dc42(0x29c)](_0x122d43, _0x18dc42(0x215))
    );
  },
  shouldForceHelper = () => {
    const _0x562fe3 = _0x5a2bbf,
      _0x8839c5 = {
        gHuPl: function (_0x4ae19a, _0x33923d) {
          return _0x4ae19a === _0x33923d;
        },
        YgNrE: _0x562fe3(0x2ad),
      },
      _0x55e5b4 = ('' + (process[_0x562fe3(0x1e4)]['AGLIT_SDK_' + _0x562fe3(0x1dd) + 'ER'] ?? ''))
        [_0x562fe3(0x273)]()
        ['toLowerCas' + 'e']();
    return (
      _0x55e5b4 === '1' ||
      _0x8839c5['gHuPl'](_0x55e5b4, _0x8839c5['YgNrE']) ||
      _0x8839c5[_0x562fe3(0x2b4)](_0x55e5b4, 'yes')
    );
  },
  resolveHelperPath = _0x13db5f => {
    const _0x1091ad = _0x5a2bbf,
      _0x19f587 = process['env']['AGLIT_SDK_' + 'IPC_HELPER' + _0x1091ad(0x20d)]?.['trim']();
    return (
      _0x19f587 ||
      (_0x13db5f['helperPath'] && _0x13db5f[_0x1091ad(0x272)]['trim']()
        ? _0x13db5f['helperPath']['trim']()
        : null)
    );
  },
  HELPER_RETRYABLE_PATTERNS = [
    /socket_connect_failed/i,
    /handshake_failed/i,
    /ipc_timeout/i,
    /xpc_timeout/i,
    /voice ws timed out/i,
    /connection closed/i,
  ],
  shouldRetryHelper = _0x350c23 =>
    HELPER_RETRYABLE_PATTERNS['some'](_0x610b22 => _0x610b22['test'](_0x350c23)),
  HELPER_AUTH_FAILURE_PATTERNS = [/unauthorized/i, /invalid token/i, /handshake rejected/i],
  shouldRestartHelper = _0x2e7589 =>
    HELPER_AUTH_FAILURE_PATTERNS[_0x5a2bbf(0x207)](_0x35dec6 => _0x35dec6['test'](_0x2e7589)),
  delay = _0x543dd5 => new Promise(_0x496844 => setTimeout(_0x496844, _0x543dd5));
class PersistentHelper {
  constructor(_0x8dced8, _0x25a0c6) {
    const _0x1c8ee4 = _0x5a2bbf;
    ((this[_0x1c8ee4(0x291)] = null),
      (this['pendingReq' + 'uests'] = new Map()),
      (this[_0x1c8ee4(0x1fa)] = ''),
      (this['readyPromi' + 'se'] = null),
      (this['maxStartAt' + 'tempts'] = -0x13cf + 0x21b7 + -0xde5),
      (this['helperPath'] = _0x8dced8),
      (this[_0x1c8ee4(0x234)] = _0x25a0c6));
  }
  [_0x5a2bbf(0x1e9) + _0x5a2bbf(0x22c)]() {
    const _0xba0f9a = _0x5a2bbf,
      _0x2a25c2 = { uNmqJ: 'pipe' };
    return this['readyPromi' + 'se']
      ? this[_0xba0f9a(0x23b) + 'se']
      : ((this['readyPromi' + 'se'] = new Promise((_0x1fcd22, _0x4d6990) => {
          const _0x49e849 = _0xba0f9a;
          ((this[_0x49e849(0x297) + 've'] = _0x1fcd22),
            (this['readyRejec' + 't'] = _0x4d6990),
            (this[_0x49e849(0x291)] = (-0x1 * -0x1a8a + -0x5 * 0x11c + -0x14fe,
            child_process_1['spawn'])(
              this[_0x49e849(0x272)],
              ['--persiste' + 'nt'],
              withWindowsHide({ stdio: ['pipe', _0x2a25c2['uNmqJ'], _0x2a25c2[_0x49e849(0x2b1)]] })
            )),
            this[_0x49e849(0x291)][_0x49e849(0x1de)]?.['setEncodin' + 'g']('utf8'),
            this[_0x49e849(0x291)]['stdout']?.['on']('data', _0x5d267e =>
              this[_0x49e849(0x286)](_0x5d267e)
            ),
            this[_0x49e849(0x291)][_0x49e849(0x25b)]?.['on'](_0x49e849(0x2a1), () => {}),
            this[_0x49e849(0x291)]['on']('error', _0xeceafb => {
              const _0x326242 = _0x49e849;
              this[_0x326242(0x1d7) + 'r'](_0xeceafb);
            }),
            this['child']['on'](_0x49e849(0x20f), _0x1e242d => {
              this['handleClos' + 'e'](_0x1e242d);
            }));
        })),
        this['readyPromi' + 'se']);
  }
  [_0x5a2bbf(0x286)](_0x3bd07c) {
    const _0x2c7f3c = _0x5a2bbf,
      _0x3163f4 = {
        HPlhL: function (_0x4b4147, _0x1e4736) {
          return _0x4b4147 === _0x1e4736;
        },
        EEgwL: function (_0x12c2a5, _0x431f52) {
          return _0x12c2a5(_0x431f52);
        },
      };
    this['buffer'] += _0x3bd07c;
    const _0x402c55 = this['buffer']['split']('\x0a');
    this[_0x2c7f3c(0x1fa)] = _0x402c55['pop']() ?? '';
    for (const _0x50423c of _0x402c55)
      if (_0x50423c[_0x2c7f3c(0x273)]())
        try {
          const _0xb69bbf = JSON[_0x2c7f3c(0x27e)](_0x50423c);
          if (_0x3163f4['HPlhL'](_0xb69bbf['ready'], !(-0x1 * 0x286 + 0x1bec + -0x1966))) {
            this['readyResol' + 've']?.();
            continue;
          }
          const _0x2f0a23 = _0xb69bbf['id'];
          if (!_0x2f0a23) continue;
          const _0x545ff2 = this['pendingReq' + 'uests'][_0x2c7f3c(0x24c)](_0x2f0a23);
          if (!_0x545ff2) continue;
          (_0x3163f4[_0x2c7f3c(0x259)](clearTimeout, _0x545ff2['timer']),
            this['pendingReq' + _0x2c7f3c(0x1da)]['delete'](_0x2f0a23),
            _0xb69bbf['ok'] === !(-0x26c9 + -0x2588 + -0x2629 * -0x2)
              ? _0x545ff2[_0x2c7f3c(0x230)](
                  new Error(_0xb69bbf['error'] || _0x2c7f3c(0x2af) + _0x2c7f3c(0x25a) + 'ror')
                )
              : _0x545ff2['resolve'](_0xb69bbf['result']));
        } catch {}
  }
  ['handleErro' + 'r'](_0x5da362) {
    const _0xfa59b4 = _0x5a2bbf;
    this[_0xfa59b4(0x262)](_0x5da362);
  }
  ['handleClos' + 'e'](_0x6f65be) {
    const _0x30f4a7 = _0x5a2bbf;
    this[_0x30f4a7(0x262)](
      new Error('Persistent' + _0x30f4a7(0x261) + _0x30f4a7(0x203) + _0x30f4a7(0x26b) + _0x6f65be)
    );
  }
  [_0x5a2bbf(0x262)](_0x2c0899) {
    const _0x117a0e = _0x5a2bbf;
    (this[_0x117a0e(0x22b) + 't']?.(_0x2c0899),
      (this[_0x117a0e(0x23b) + 'se'] = null),
      (this[_0x117a0e(0x297) + 've'] = void (0x8e + -0x2ed + 0x25f)),
      (this[_0x117a0e(0x22b) + 't'] = void (0x16cb * -0x1 + -0x1d9 + 0x1 * 0x18a4)));
    for (const _0x5132d9 of this[_0x117a0e(0x20b) + 'uests']['values']())
      (clearTimeout(_0x5132d9['timer']), _0x5132d9['reject'](_0x2c0899));
    (this['pendingReq' + _0x117a0e(0x1da)]['clear'](),
      this['child'] && (this[_0x117a0e(0x291)][_0x117a0e(0x1eb)](), (this['child'] = null)));
  }
  async [_0x5a2bbf(0x26e)](_0x1983ab, _0xe9555b) {
    const _0x18023f = _0x5a2bbf,
      _0xe68483 = {
        JZnCM: function (_0x52b77d, _0xa2ed5c) {
          return _0x52b77d(_0xa2ed5c);
        },
        hGjAz: function (_0x4eb175, _0x41a2a4, _0x153a8f) {
          return _0x4eb175(_0x41a2a4, _0x153a8f);
        },
        lGHZa: function (_0x512f97, _0x3fa283) {
          return _0x512f97 + _0x3fa283;
        },
        yPpXG: function (_0x724626, _0x33931e) {
          return _0x724626 + _0x33931e;
        },
      };
    for (
      let _0x4b381b = -0x1 * -0x11fd + -0xab5 * 0x2 + -0x36d * -0x1;
      _0x4b381b < this[_0x18023f(0x299) + 'tempts'];
      _0x4b381b++
    )
      try {
        await this[_0x18023f(0x1e9) + 'ted']();
        break;
      } catch (_0xdd0de6) {
        if (
          _0x4b381b ===
          this[_0x18023f(0x299) + _0x18023f(0x204)] - (-0x7 * 0x1 + 0x1009 + -0x1001)
        )
          throw _0xdd0de6;
        await delay(
          (0x1504 + -0x4bc + -0xfe4) * _0xe68483['yPpXG'](_0x4b381b, 0x1240 + -0x77c + -0x1 * 0xac3)
        );
      }
    if (!this['child']?.['stdin'])
      throw new Error('Persistent' + _0x18023f(0x2a4) + 't\x20availabl' + 'e');
    const _0x42863d = crypto_1[_0x18023f(0x225)]['randomUUID']();
    return new Promise((_0x1050c1, _0x3e8ea9) => {
      const _0x19fc06 = _0x18023f,
        _0x4a7608 = _0xe68483[_0x19fc06(0x219)](
          setTimeout,
          () => {
            const _0x511068 = _0x19fc06;
            (this[_0x511068(0x20b) + 'uests']['delete'](_0x42863d),
              _0xe68483['JZnCM'](
                _0x3e8ea9,
                new Error(
                  _0x511068(0x2af) +
                    '\x20helper\x20ti' +
                    'meout\x20afte' +
                    'r\x20' +
                    _0xe9555b +
                    'ms'
                )
              ));
          },
          _0xe9555b
        );
      this[_0x19fc06(0x20b) + 'uests'][_0x19fc06(0x222)](_0x42863d, {
        resolve: _0x1050c1,
        reject: _0x3e8ea9,
        timer: _0x4a7608,
      });
      const _0x375129 = JSON[_0x19fc06(0x251)]({
        id: _0x42863d,
        configPath: this['configPath'],
        timeoutMs: _0xe9555b,
        request: _0x1983ab,
      });
      this[_0x19fc06(0x291)]['stdin']['write'](_0xe68483[_0x19fc06(0x28c)](_0x375129, '\x0a'));
    });
  }
  ['destroy']() {
    const _0x214682 = _0x5a2bbf;
    this['cleanup'](new Error('Helper\x20des' + _0x214682(0x256)));
  }
}
const persistentHelpers = new Map(),
  getPersistentHelper = (_0xb5ed32, _0x21e469) => {
    const _0xbebb54 = _0xb5ed32 + ':' + _0x21e469;
    return (
      persistentHelpers['has'](_0xbebb54) ||
        persistentHelpers['set'](_0xbebb54, new PersistentHelper(_0xb5ed32, _0x21e469)),
      persistentHelpers['get'](_0xbebb54)
    );
  },
  resetPersistentHelper = (_0x5ad9c5, _0x3c8ac7) => {
    const _0x25dedf = _0x5a2bbf,
      _0x55bbaa = _0x5ad9c5 + ':' + _0x3c8ac7,
      _0x1fcd0c = persistentHelpers['get'](_0x55bbaa);
    _0x1fcd0c && (_0x1fcd0c['destroy'](), persistentHelpers[_0x25dedf(0x287)](_0x55bbaa));
  },
  runHelperOnce = async (_0x45925c, _0x5ee038, _0xc3520c) =>
    new Promise((_0x18ebe0, _0x29f4fa) => {
      const _0x294a0f = _0x5a2bbf,
        _0x4f81bd = {
          IJzVJ: function (_0x5a8f0b, _0x57a631) {
            return _0x5a8f0b(_0x57a631);
          },
          GFVQy: function (_0x2f5337, _0x483208) {
            return _0x2f5337 === _0x483208;
          },
          AwmRA: function (_0x228f95, _0x1d8e36, _0x13aeff) {
            return _0x228f95(_0x1d8e36, _0x13aeff);
          },
          VCbmn: 'data',
          OjmGZ: _0x294a0f(0x1f2),
          icBAF: 'close',
        },
        _0x2a7a81 = (0xf * -0x243 + 0x1 * 0x1d10 + -0xf * -0x53, child_process_1[_0x294a0f(0x2a8)])(
          _0x45925c,
          [],
          withWindowsHide({ stdio: [_0x294a0f(0x28a), _0x294a0f(0x28a), _0x294a0f(0x28a)] })
        ),
        _0x53b383 = [],
        _0x5c72fd = [];
      let _0x23a068 = !(0x12 * -0x1e5 + -0x533 + 0x274e);
      const _0x178470 = _0x1a5f8f => {
          _0x23a068 || ((_0x23a068 = !(0x191 + 0x2 * -0x1ab + 0x1c5)), _0x18ebe0(_0x1a5f8f));
        },
        _0x2b9951 = _0x4f81bd['AwmRA'](
          setTimeout,
          () => {
            const _0x3d32c5 = _0x294a0f;
            (_0x2a7a81[_0x3d32c5(0x1eb)]('SIGKILL'),
              _0x178470({
                ok: !(0x24bb + 0x2104 + 0x45be * -0x1),
                error:
                  'Local\x20SDK\x20' +
                  _0x3d32c5(0x26a) +
                  _0x3d32c5(0x276) +
                  'fter\x20' +
                  _0xc3520c +
                  'ms',
                retryable: !(0x8ba + -0x19ad + 0x1 * 0x10f3),
              }));
          },
          _0xc3520c
        );
      if (!_0x2a7a81['stdout'] || !_0x2a7a81[_0x294a0f(0x25b)] || !_0x2a7a81[_0x294a0f(0x23e)]) {
        (clearTimeout(_0x2b9951),
          _0x2a7a81[_0x294a0f(0x1eb)]('SIGKILL'),
          _0x4f81bd['IJzVJ'](_0x178470, {
            ok: !(0x3a * -0x6 + -0x2068 + 0x21c5),
            error:
              _0x294a0f(0x1e6) +
              _0x294a0f(0x26a) +
              _0x294a0f(0x229) +
              '\x20initializ' +
              _0x294a0f(0x2ac) +
              'pes',
            retryable: !(-0x1 * 0xa51 + 0xc2e + -0x1dd),
          }));
        return;
      }
      (_0x2a7a81[_0x294a0f(0x1de)]['on'](_0x4f81bd['VCbmn'], _0x6aa087 => {
        const _0x397ce1 = _0x294a0f;
        _0x53b383['push'](Buffer[_0x397ce1(0x1ef)](_0x6aa087));
      }),
        _0x2a7a81['stderr']['on']('data', _0x3be706 => {
          const _0x1ec267 = _0x294a0f;
          _0x5c72fd[_0x1ec267(0x1df)](Buffer[_0x1ec267(0x1ef)](_0x3be706));
        }),
        _0x2a7a81['on'](_0x4f81bd[_0x294a0f(0x28d)], _0xbd74c4 => {
          (clearTimeout(_0x2b9951), _0x29f4fa(_0xbd74c4));
        }),
        _0x2a7a81['on'](_0x4f81bd[_0x294a0f(0x293)], _0x36cbba => {
          const _0x2506fe = _0x294a0f;
          _0x4f81bd['IJzVJ'](clearTimeout, _0x2b9951);
          const _0x172353 = Buffer[_0x2506fe(0x235)](_0x53b383)
              [_0x2506fe(0x25e)](_0x2506fe(0x275))
              [_0x2506fe(0x273)](),
            _0x232d0b = Buffer['concat'](_0x5c72fd)[_0x2506fe(0x25e)](_0x2506fe(0x275))['trim']();
          if (!_0x172353) {
            const _0x2ed543 = _0x232d0b ? ':\x20' + _0x232d0b : '';
            _0x178470({
              ok: _0x4f81bd[_0x2506fe(0x1f4)](_0x36cbba, -0x219d + -0x1a7 * 0xa + 0x3223),
              exitCode: _0x36cbba,
              error:
                _0x36cbba === 0x6 * -0x64f + 0x1 * -0x1eb7 + 0x4491
                  ? void (0x6b + -0x6a * 0x2a + 0x10f9)
                  : _0x2506fe(0x1e6) +
                    _0x2506fe(0x26a) +
                    _0x2506fe(0x278) +
                    _0x2506fe(0x1ed) +
                    _0x36cbba +
                    _0x2ed543,
              stderr: _0x232d0b,
            });
            return;
          }
          try {
            const _0x11a81a = JSON['parse'](_0x172353);
            if (_0x11a81a?.['ok'] === !(-0x9fd * -0x1 + 0x44 * -0x3 + -0x10 * 0x93)) {
              _0x4f81bd['IJzVJ'](_0x178470, {
                ok: !(-0x1524 + -0x1e8e + 0x5 * 0xa57),
                error: _0x11a81a?.['error'] || 'Local\x20SDK\x20' + 'IPC\x20helper' + '\x20error',
                retryable: !!_0x11a81a?.['retryable'],
                stdout: _0x172353,
                stderr: _0x232d0b,
                exitCode: _0x36cbba,
              });
              return;
            }
            _0x178470({
              ok: !(0x19f1 + 0x1253 + -0x2c44),
              result: _0x11a81a?.[_0x2506fe(0x2ab)],
              stdout: _0x172353,
              stderr: _0x232d0b,
              exitCode: _0x36cbba,
            });
          } catch {
            _0x178470({
              ok: !(-0xe9d + 0xf1b + 0x7d * -0x1),
              error:
                'Local\x20SDK\x20' +
                _0x2506fe(0x26a) +
                _0x2506fe(0x1e1) +
                'invalid\x20re' +
                _0x2506fe(0x24f),
              stdout: _0x172353,
              stderr: _0x232d0b,
              exitCode: _0x36cbba,
            });
          }
        }),
        _0x2a7a81['stdin'][_0x294a0f(0x289)](_0x5ee038),
        _0x2a7a81['stdin'][_0x294a0f(0x294)]());
    }),
  usePersistentHelper = () => {
    const _0x46fc3e = _0x5a2bbf,
      _0x20327c = { XSVsG: _0x46fc3e(0x2ad) },
      _0x1c43f8 = ('' +
        (process['env'][_0x46fc3e(0x1e5) + _0x46fc3e(0x236) + _0x46fc3e(0x28b)] ?? '1'))
        ['trim']()
        [_0x46fc3e(0x24a) + 'e']();
    return (
      _0x1c43f8 === '1' ||
      _0x1c43f8 === _0x20327c[_0x46fc3e(0x27b)] ||
      _0x1c43f8 === _0x46fc3e(0x215)
    );
  },
  callViaHelper = async (_0x43ac62, _0x3e02f2, _0x260632) => {
    const _0x278cd9 = _0x5a2bbf,
      _0x12ff0b = {
        wJtQR: function (_0x27d1d7, _0x551662) {
          return _0x27d1d7(_0x551662);
        },
        bIqnC: _0x278cd9(0x1e6) + _0x278cd9(0x26a) + _0x278cd9(0x22d) + _0x278cd9(0x29f),
        KkHpJ: function (_0x2fe469, _0xb66025, _0x5645fc, _0x3a1d5a) {
          return _0x2fe469(_0xb66025, _0x5645fc, _0x3a1d5a);
        },
        EVwhG: _0x278cd9(0x1e6) + 'IPC\x20helper' + _0x278cd9(0x2a6),
        GSoNc: '\x20|\x20',
        ckzNS: function (_0x1a37a5, _0x1972fb) {
          return _0x1a37a5 * _0x1972fb;
        },
        uoQKH:
          _0x278cd9(0x1e6) +
          'IPC\x20helper' +
          '\x20retry\x20att' +
          'empts\x20exha' +
          _0x278cd9(0x23a),
      },
      _0x3d5c0d = loadConfig(_0x3e02f2),
      _0x5a17c0 = _0x12ff0b['wJtQR'](resolveHelperPath, _0x3d5c0d);
    if (!_0x5a17c0 || !fs_1['default']['existsSync'](_0x5a17c0))
      throw new Error(_0x12ff0b[_0x278cd9(0x257)]);
    if (usePersistentHelper()) {
      const _0x219f0e = getPersistentHelper(_0x5a17c0, _0x3e02f2);
      try {
        return await _0x219f0e['send'](_0x43ac62, _0x260632);
      } catch (_0x1c2ba3) {
        const _0x32797a =
          _0x1c2ba3 instanceof Error ? _0x1c2ba3[_0x278cd9(0x244)] : String(_0x1c2ba3);
        if (shouldRestartHelper(_0x32797a))
          return (
            resetPersistentHelper(_0x5a17c0, _0x3e02f2),
            await getPersistentHelper(_0x5a17c0, _0x3e02f2)['send'](_0x43ac62, _0x260632)
          );
        throw _0x1c2ba3;
      }
    }
    const _0x806e75 = 0x2 * -0xb2e + 0xeac + -0x1 * -0x7b5,
      _0x257984 = JSON['stringify']({
        configPath: _0x3e02f2,
        timeoutMs: _0x260632,
        request: _0x43ac62,
      });
    for (
      let _0xa9f628 = -0x16cf + -0x1 * -0x1258 + -0x2 * -0x23c;
      _0xa9f628 <= _0x806e75;
      _0xa9f628 += -0x2 * -0x113d + 0x1d0 * 0x1 + -0x2449 * 0x1
    ) {
      const _0x1d9ca6 = await _0x12ff0b[_0x278cd9(0x274)](
        runHelperOnce,
        _0x5a17c0,
        _0x257984,
        _0x260632
      );
      if (_0x1d9ca6['ok']) return _0x1d9ca6['result'];
      const _0x416882 = [
        _0x1d9ca6[_0x278cd9(0x1f2)] || _0x12ff0b[_0x278cd9(0x2a2)],
        _0x1d9ca6[_0x278cd9(0x25b)] ? _0x278cd9(0x255) + _0x1d9ca6[_0x278cd9(0x25b)] : '',
        _0x1d9ca6['stdout'] ? _0x278cd9(0x26c) + _0x1d9ca6['stdout'] : '',
      ]
        [_0x278cd9(0x290)](Boolean)
        [_0x278cd9(0x2a3)](_0x12ff0b['GSoNc']);
      if ((_0x1d9ca6['retryable'] || shouldRetryHelper(_0x416882)) && _0xa9f628 < _0x806e75) {
        await _0x12ff0b[_0x278cd9(0x268)](
          delay,
          _0x12ff0b[_0x278cd9(0x1e8)](-0x1 * -0x24f7 + -0x2f6 + -0x200d, _0xa9f628)
        );
        continue;
      }
      throw new Error(_0x416882);
    }
    throw new Error(_0x12ff0b['uoQKH']);
  },
  shouldLogIpc = () => {
    const _0x1b9da7 = _0x5a2bbf,
      _0xe9a0ef = {
        bmerL: function (_0x5e4e3d, _0x4f857b) {
          return _0x5e4e3d === _0x4f857b;
        },
        GkjVk: 'true',
      },
      _0x235d65 = ('' + (process['env'][_0x1b9da7(0x1e5) + 'LOG_IPC_RE' + 'QUESTS'] ?? ''))
        ['trim']()
        ['toLowerCas' + 'e']();
    return (
      _0x235d65 === '1' || _0xe9a0ef['bmerL'](_0x235d65, _0xe9a0ef['GkjVk']) || _0x235d65 === 'yes'
    );
  },
  allowSocketFallback = () => {
    const _0x3d8e9b = _0x5a2bbf,
      _0x56742c = ('' +
        (process[_0x3d8e9b(0x1e4)]['AGLIT_SDK_' + 'ALLOW_SOCK' + 'ET_FALLBAC' + 'K'] ?? ''))
        ['trim']()
        ['toLowerCas' + 'e']();
    return _0x56742c === '1' || _0x56742c === _0x3d8e9b(0x2ad) || _0x56742c === 'yes';
  },
  SOCKET_RETRYABLE_PATTERNS = [
    /Local SDK IPC connection closed/i,
    /Local SDK IPC timeout/i,
    /Local SDK IPC handshake/i,
    /Local SDK IPC connection reset/i,
    /ECONNREFUSED/i,
    /ECONNRESET/i,
    /EPIPE/i,
    /ENOENT/i,
  ],
  SOCKET_RETRY_DELAYS_MS = [
    0x1dc3 + 0x91d + -0x264a,
    0x20f7 + 0x14a4 + 0x137 * -0x2b,
    -0x1 * 0x2683 + 0x742 + 0x21fd,
  ],
  shouldRetrySocket = _0x573010 =>
    SOCKET_RETRYABLE_PATTERNS[_0x5a2bbf(0x207)](_0x302528 => _0x302528['test'](_0x573010)),
  isSocketPermissionError = _0x1f8f0b => {
    const _0x48fbd8 = _0x5a2bbf,
      _0x18dbdd = {
        NSZEG: function (_0x112732, _0x332171) {
          return _0x112732 instanceof _0x332171;
        },
        ETBWX: 'object',
        pnZVx: 'EACCES',
      },
      _0x1d38d0 = _0x18dbdd[_0x48fbd8(0x241)](_0x1f8f0b, Error)
        ? _0x1f8f0b[_0x48fbd8(0x244)]
        : _0x1f8f0b && typeof _0x1f8f0b == _0x18dbdd['ETBWX'] && _0x48fbd8(0x244) in _0x1f8f0b
          ? String(_0x1f8f0b[_0x48fbd8(0x244)])
          : String(_0x1f8f0b ?? ''),
      _0x3a5cb0 =
        _0x1f8f0b && typeof _0x1f8f0b == _0x48fbd8(0x281) && 'code' in _0x1f8f0b
          ? String(_0x1f8f0b[_0x48fbd8(0x214)] || '')
          : '';
    return (
      _0x3a5cb0 === 'EPERM' ||
      _0x3a5cb0 === _0x18dbdd[_0x48fbd8(0x232)] ||
      /operation not permitted/i[_0x48fbd8(0x245)](_0x1d38d0) ||
      /permission denied/i['test'](_0x1d38d0)
    );
  },
  isHelperMissingError = _0x33b2a3 => {
    const _0x31a39c = _0x5a2bbf,
      _0x455471 = {
        kpPvG: function (_0x30425a, _0x314802) {
          return _0x30425a != _0x314802;
        },
        kXTPH: 'helper\x20not' + '\x20available',
        zWjwQ: function (_0x2a060f, _0x3a6e55) {
          return _0x2a060f === _0x3a6e55;
        },
        hxyhl: _0x31a39c(0x26d),
      };
    if (!_0x33b2a3 || _0x455471['kpPvG'](typeof _0x33b2a3, _0x31a39c(0x281)))
      return !(0x4af + -0xc84 + -0x1 * -0x7d6);
    const _0x524b85 = _0x33b2a3[_0x31a39c(0x244)] || '',
      _0x5c5879 = _0x33b2a3['code'] || '';
    return (
      _0x524b85[_0x31a39c(0x249)](_0x455471[_0x31a39c(0x1f8)]) ||
      _0x524b85['includes']('ENOENT') ||
      _0x455471['zWjwQ'](_0x5c5879, _0x455471[_0x31a39c(0x218)])
    );
  },
  createIpcFetch = _0x35d8ca => async (_0x399cab, _0x131389) => {
    const _0xf67331 = _0x5a2bbf,
      _0x3fb66a = {
        eySbz: function (_0x427398, _0x48e399) {
          return _0x427398 == _0x48e399;
        },
      },
      _0x199f9a = _0x3fb66a['eySbz'](typeof _0x399cab, 'string')
        ? new URL(_0x399cab)
        : new URL(_0x399cab['toString']()),
      _0x1eda8a = (_0x131389?.[_0xf67331(0x238)] ?? _0xf67331(0x233))['toUpperCas' + 'e'](),
      _0x108651 = normalizeHeaders(_0x131389?.[_0xf67331(0x266)]),
      _0x1b9190 = await parseRequestBody(
        _0x131389?.[_0xf67331(0x271)] ?? void (0x8 * -0x2bf + 0x2 * -0x43c + 0x1e70),
        _0x108651
      ),
      _0x1833f6 = await callLocalSdkIpc(
        {
          method: _0x1eda8a,
          path: '' + _0x199f9a['pathname'] + _0x199f9a['search'],
          body: _0x1b9190,
          headers: _0x108651,
        },
        _0x35d8ca
      );
    return buildResponse(_0x1833f6, -0x79 * -0x1b + -0x14c2 + 0x8c7);
  };
exports['createIpcF' + _0x5a2bbf(0x254)] = createIpcFetch;
class PersistentIpcConnection {
  constructor(_0x81f222) {
    const _0xa971bb = _0x5a2bbf;
    ((this[_0xa971bb(0x234)] = _0x81f222),
      (this[_0xa971bb(0x27d)] = null),
      (this[_0xa971bb(0x279) + _0xa971bb(0x246)] = new Map()),
      (this['buffer'] = ''),
      (this['readyPromi' + 'se'] = null),
      (this['handshakeT' + 'imer'] = null),
      (this[_0xa971bb(0x216)] = loadConfig(_0x81f222)));
  }
  [_0x5a2bbf(0x248) + 'ig']() {
    const _0x1a106f = _0x5a2bbf,
      _0x51c331 = {
        TTksN: function (_0x37761e, _0x50478f) {
          return _0x37761e !== _0x50478f;
        },
      },
      _0x11f4e = loadConfig(this['configPath']);
    (!this[_0x1a106f(0x216)] ||
      _0x51c331[_0x1a106f(0x1e7)](_0x11f4e[_0x1a106f(0x231)], this['config']['endpoint']) ||
      _0x11f4e['token'] !== this['config']['token']) &&
      ((this[_0x1a106f(0x216)] = _0x11f4e), this[_0x1a106f(0x292)]());
  }
  [_0x5a2bbf(0x292)]() {
    const _0x32b78e = _0x5a2bbf,
      _0xb52e77 = { fUGyE: 'Local\x20SDK\x20' + _0x32b78e(0x252) + 'tion\x20reset' };
    (this[_0x32b78e(0x27d)] &&
      (this[_0x32b78e(0x27d)][_0x32b78e(0x25c)](), (this['socket'] = null)),
      this[_0x32b78e(0x22b) + 't'] && this['readyRejec' + 't'](new Error(_0xb52e77['fUGyE'])),
      this['handshakeT' + _0x32b78e(0x2a0)] &&
        (clearTimeout(this[_0x32b78e(0x22f) + _0x32b78e(0x2a0)]),
        (this['handshakeT' + 'imer'] = null)),
      (this[_0x32b78e(0x23b) + 'se'] = null),
      (this[_0x32b78e(0x297) + 've'] = void (0x1 * 0x224f + 0x1999 + -0xc * 0x4fe)),
      (this['readyRejec' + 't'] = void (0x83 * 0x24 + -0x2dc + -0xf90)));
  }
  [_0x5a2bbf(0x1fd) + _0x5a2bbf(0x23f)]() {
    const _0xa4c602 = _0x5a2bbf,
      _0x21fd4e = { zxymT: _0xa4c602(0x26f) };
    if (this['readyPromi' + 'se']) return this[_0xa4c602(0x23b) + 'se'];
    if ((this['ensureConf' + 'ig'](), !this[_0xa4c602(0x27d)])) {
      if (!this[_0xa4c602(0x216)][_0xa4c602(0x231)])
        throw new Error('Local\x20SDK\x20' + 'IPC\x20endpoi' + _0xa4c602(0x258) + '.');
      ((this[_0xa4c602(0x27d)] = net_1['default']['createConn' + _0xa4c602(0x27f)](
        this[_0xa4c602(0x216)]['endpoint']
      )),
        this['socket'][_0xa4c602(0x29b) + 'g']('utf8'),
        this[_0xa4c602(0x27d)]['on'](_0x21fd4e[_0xa4c602(0x284)], () =>
          this['sendHandsh' + _0xa4c602(0x27c)]()
        ),
        this[_0xa4c602(0x27d)]['on'](_0xa4c602(0x2a1), _0x22851b =>
          this[_0xa4c602(0x286)](_0x22851b)
        ),
        this[_0xa4c602(0x27d)]['on'](_0xa4c602(0x1f2), _0x45f067 =>
          this['handleErro' + 'r'](_0x45f067)
        ),
        this[_0xa4c602(0x27d)]['on'](_0xa4c602(0x20f), () => this[_0xa4c602(0x1ea) + 'e']()));
    }
    return (
      (this[_0xa4c602(0x23b) + 'se'] = new Promise((_0x17919b, _0x51e8f1) => {
        const _0x47192e = _0xa4c602;
        ((this['readyResol' + 've'] = _0x17919b), (this[_0x47192e(0x22b) + 't'] = _0x51e8f1));
      })),
      (this['handshakeT' + _0xa4c602(0x2a0)] = setTimeout(() => {
        const _0x15f404 = _0xa4c602,
          _0x3aaf5e = new Error(
            _0x15f404(0x1e6) +
              _0x15f404(0x20a) +
              _0x15f404(0x280) +
              't\x20after\x20' +
              HANDSHAKE_TIMEOUT_MS +
              'ms'
          );
        (this[_0x15f404(0x262)](_0x3aaf5e), this[_0x15f404(0x22b) + 't']?.(_0x3aaf5e));
      }, HANDSHAKE_TIMEOUT_MS)),
      this['readyPromi' + 'se']
    );
  }
  [_0x5a2bbf(0x209) + 'ake']() {
    const _0x16dc9d = _0x5a2bbf;
    if (this['socket']) {
      if (!this[_0x16dc9d(0x216)]['token']) {
        this['handleErro' + 'r'](new Error(_0x16dc9d(0x1e6) + 'IPC\x20token\x20' + 'missing.'));
        return;
      }
      this['socket'][_0x16dc9d(0x289)](
        JSON[_0x16dc9d(0x251)]({ type: HANDSHAKE_TYPE, token: this['config']['token'] }) + '\x0a'
      );
    }
  }
  ['handleData'](_0x157efa) {
    const _0x3eba95 = _0x5a2bbf,
      _0x2d1e53 = {
        aKQpi: _0x3eba95(0x275),
        mYfdz: function (_0x805e28, _0x5282df) {
          return _0x805e28 === _0x5282df;
        },
        VZFWJ: function (_0x58ea51, _0x1e9282) {
          return _0x58ea51 == _0x1e9282;
        },
        QvFUE: _0x3eba95(0x250),
      },
      _0x47b8e0 =
        typeof _0x157efa == _0x3eba95(0x250)
          ? _0x157efa
          : _0x157efa[_0x3eba95(0x25e)](_0x2d1e53['aKQpi']);
    this[_0x3eba95(0x1fa)] += _0x47b8e0;
    const _0x41a174 = this[_0x3eba95(0x1fa)]['split']('\x0a');
    this['buffer'] = _0x41a174['pop']() ?? '';
    for (const _0x77245c of _0x41a174) {
      if (!_0x77245c[_0x3eba95(0x273)]()) continue;
      let _0x35a93d;
      try {
        _0x35a93d = JSON['parse'](_0x77245c);
      } catch (_0x1cc189) {
        this['handleErro' + 'r'](_0x1cc189);
        continue;
      }
      if (_0x2d1e53['mYfdz'](_0x35a93d[_0x3eba95(0x212)], HANDSHAKE_TYPE)) {
        _0x35a93d['ok'] === !(-0x2e2 * 0x7 + -0x1 * -0x1f91 + 0x109 * -0xb)
          ? (this[_0x3eba95(0x22f) + _0x3eba95(0x2a0)] &&
              (clearTimeout(this['handshakeT' + 'imer']), (this['handshakeT' + 'imer'] = null)),
            this[_0x3eba95(0x297) + 've']?.())
          : (this['handshakeT' + 'imer'] &&
              (clearTimeout(this[_0x3eba95(0x22f) + _0x3eba95(0x2a0)]),
              (this['handshakeT' + 'imer'] = null)),
            this[_0x3eba95(0x22b) + 't']?.(
              new Error(
                _0x35a93d[_0x3eba95(0x1f2)] ||
                  _0x3eba95(0x1e6) + _0x3eba95(0x20a) + _0x3eba95(0x1ec) + 'ed'
              )
            ),
            this[_0x3eba95(0x292)]());
        continue;
      }
      const _0x25f584 = _0x2d1e53[_0x3eba95(0x221)](typeof _0x35a93d['id'], _0x2d1e53['QvFUE'])
        ? _0x35a93d['id']
        : String(_0x35a93d['id'] ?? '');
      if (!_0x25f584) continue;
      const _0x520d86 = this[_0x3eba95(0x279) + 'ponses']['get'](_0x25f584);
      if (_0x520d86) {
        if (
          (clearTimeout(_0x520d86[_0x3eba95(0x1f9)]),
          this[_0x3eba95(0x279) + _0x3eba95(0x246)][_0x3eba95(0x287)](_0x25f584),
          _0x35a93d['ok'] === !(0x1ff3 + -0x3 * -0x10d + 0x257 * -0xf))
        ) {
          _0x520d86['reject'](new Error(_0x35a93d['error'] || _0x3eba95(0x1e6) + _0x3eba95(0x208)));
          continue;
        }
        _0x520d86[_0x3eba95(0x288)](_0x35a93d[_0x3eba95(0x2ab)]);
      }
    }
  }
  [_0x5a2bbf(0x1d7) + 'r'](_0x5043a5) {
    const _0x2e7a59 = _0x5a2bbf;
    this[_0x2e7a59(0x262)](_0x5043a5);
  }
  [_0x5a2bbf(0x1ea) + 'e']() {
    const _0x33834b = _0x5a2bbf;
    this['cleanup'](new Error(_0x33834b(0x1e6) + _0x33834b(0x252) + _0x33834b(0x2ae) + 'd'));
  }
  ['cleanup'](_0xa5bea7) {
    const _0x1d4be8 = _0x5a2bbf,
      _0x28e549 = {
        pqjDl: function (_0x5580de, _0x4961a5) {
          return _0x5580de(_0x4961a5);
        },
        tIlJy: function (_0x227f73, _0xd3d129) {
          return _0x227f73(_0xd3d129);
        },
      };
    (this[_0x1d4be8(0x27d)] &&
      (this[_0x1d4be8(0x27d)]['destroy'](), (this[_0x1d4be8(0x27d)] = null)),
      this[_0x1d4be8(0x22f) + _0x1d4be8(0x2a0)] &&
        (_0x28e549[_0x1d4be8(0x201)](clearTimeout, this[_0x1d4be8(0x22f) + _0x1d4be8(0x2a0)]),
        (this['handshakeT' + 'imer'] = null)),
      (this[_0x1d4be8(0x23b) + 'se'] = null),
      (this['readyResol' + 've'] = void (0xb * -0x1c1 + -0x9cc + 0x1d17)),
      (this['readyRejec' + 't'] = void (0x1d * -0xed + 0x1 * -0x157d + 0x3056)));
    for (const _0x20564c of this[_0x1d4be8(0x279) + _0x1d4be8(0x246)]['values']())
      (_0x28e549['tIlJy'](clearTimeout, _0x20564c['timer']),
        _0x20564c[_0x1d4be8(0x230)](_0xa5bea7));
    this['pendingRes' + _0x1d4be8(0x246)][_0x1d4be8(0x200)]();
  }
  ['close']() {
    const _0x5370cf = _0x5a2bbf;
    this[_0x5370cf(0x262)](
      new Error(_0x5370cf(0x1e6) + 'IPC\x20connec' + 'tion\x20close' + _0x5370cf(0x23d) + 't')
    );
  }
  async [_0x5a2bbf(0x26e)](_0x4cf45b, _0x4ece96) {
    const _0x3dd02b = _0x5a2bbf,
      _0x39b4ca = {
        hoFEV: 'Local\x20SDK\x20' + _0x3dd02b(0x252) + 'tion\x20is\x20no' + _0x3dd02b(0x28e) + 'e',
      };
    if ((await this[_0x3dd02b(0x1fd) + 'ected'](), !this[_0x3dd02b(0x27d)]))
      throw new Error(_0x39b4ca[_0x3dd02b(0x1f7)]);
    return new Promise((_0x2b60ec, _0x55ffcc) => {
      const _0x328b0d = _0x3dd02b,
        _0x60ce87 = _0x4cf45b['id'],
        _0x36187a = setTimeout(() => {
          const _0x4b066e = _0xf69a;
          this[_0x4b066e(0x279) + 'ponses'][_0x4b066e(0x287)](_0x60ce87);
          const _0xb4ce4b = new Error(
            'Local\x20SDK\x20' + _0x4b066e(0x227) + 't\x20after\x20' + _0x4ece96 + 'ms'
          );
          (this['cleanup'](_0xb4ce4b), _0x55ffcc(_0xb4ce4b));
        }, _0x4ece96);
      (this['pendingRes' + 'ponses'][_0x328b0d(0x222)](_0x60ce87, {
        resolve: _0x2b60ec,
        reject: _0x55ffcc,
        timer: _0x36187a,
      }),
        this['socket'][_0x328b0d(0x289)](JSON[_0x328b0d(0x251)](_0x4cf45b) + '\x0a'));
    });
  }
}
const connectionPool = new Map(),
  closeLocalSdkIpcConnections = () => {
    const _0x5d7777 = _0x5a2bbf;
    for (const _0x716d3f of connectionPool['values']()) _0x716d3f[_0x5d7777(0x20f)]();
    connectionPool['clear']();
    for (const _0x48145b of persistentHelpers[_0x5d7777(0x25d)]()) _0x48145b['destroy']();
    persistentHelpers[_0x5d7777(0x200)]();
  };
exports[_0x5a2bbf(0x226) + _0x5a2bbf(0x2a7) + _0x5a2bbf(0x296)] = closeLocalSdkIpcConnections;
function _0x4c11() {
  const _0x7d5900 = [
    'zxHPC3rZu3LUyW',
    'C3bVBNnL',
    'C3rYAw5N',
    'C3rYAw5NAwz5',
    'svbdignVBM5LyW',
    'D2LUzg93C0HPza',
    'zxrJAa',
    'C3rKzxjYoIa',
    'DhjVEwvK',
    'yKLXBKm',
    'BNqGBwLZC2LUzW',
    'ruvND0W',
    'igHLBhbLCIbLCG',
    'C3rKzxjY',
    'zgvZDhjVEq',
    'DMfSDwvZ',
    'Dg9tDhjPBMC',
    'CMvZB2X2zuXVyW',
    'Dg9Rzw4',
    'igHLBhbLCIbLEa',
    'y2XLyw51Ca',
    'y3jLyxrLsxbJrG',
    'ig5VDcbMB3vUza',
    'BgvUz3rO',
    'AgvHzgvYCW',
    'wvDbwgC',
    'D0P0uvi',
    'zMf1Bhq',
    'svbdigHLBhbLCG',
    'y29Kzsa',
    'C3rKB3v0oIa',
    'ru5pru5u',
    'C2vUza',
    'y29UBMvJDa',
    'rhzszKW',
    'yM9KEq',
    'AgvSCgvYugf0Aa',
    'DhjPBq',
    's2TiCeO',
    'DxrMoa',
    'ihrPBwvVDxqGyq',
    'BenSAwvUDa',
    'igv4AxrLzcb3Aq',
    'CgvUzgLUz1jLCW',
    'DhjHBNnWB3j0',
    'wfnwC0C',
    'ywTL',
    'C29JA2v0',
    'CgfYC2u',
    'zwn0Aw9U',
    'ywTLihrPBwvVDq',
    'B2jQzwn0',
    'y2HPBgrFChjVyW',
    'qLLqqvntx1HqqW',
    'ENH5Bvq',
    'ig9YihrVA2vUlG',
    'AgfUzgXLrgf0yq',
    'zgvSzxrL',
    'CMvZB2X2zq',
    'D3jPDgu',
    'CgLWzq',
    'x0HftfbfuG',
    'BeDiwMe',
    't2PTr1O',
    'DcbHDMfPBgfIBa',
    'CgXHDgzVCM0',
    'zMLSDgvY',
    'y2HPBgq',
    'CMvZDgfYDa',
    'Awncquy',
    'zw5K',
    'CMvKDwnL',
    'zwn0Aw9UCW',
    'CMvHzhLszxnVBa',
    'yMfZzty0',
    'Bwf4u3rHCNrbDa',
    'C3rHCNrZv2L0Aa',
    'C2v0rw5JB2rPBG',
    'AhPzsvu',
    'quDmsvrFvvnfuG',
    'ywXtzgTdB25MAq',
    'ywjSzq',
    'Aw1LCG',
    'zgf0yq',
    'rvz3AeC',
    'AM9PBG',
    'igHLBhbLCIbUBW',
    'C2XPy2u',
    'igvYCM9Y',
    'u2rRsxbJq29UBG',
    'C3bHD24',
    'lI9KzxnRDg9Wlq',
    'y3j5ChrV',
    'CMvZDwX0',
    'zsbZDgrPBYbWAq',
    'Dhj1zq',
    'DgLVBIbJBg9Zzq',
    'ugvYC2LZDgvUDa',
    'ihj1BM5PBMC/',
    'Du5TCuO',
    'CMvHzezPBgvtEq',
    'qxbWrgf0yq',
    'z0H1ugW',
    'AgfUzgXLrxjYBW',
    'yxbWBgLJyxrPBW',
    'Dvn0ww0',
    'DwvZDhm',
    'ntaZntG4Be9cC09R',
    'ufvu',
    'rK9sq0vFsevmua',
    'C3rKB3v0',
    'ChvZAa',
    'Ag9TzwrPCG',
    'ihjLDhvYBMvKia',
    'ru55zK0',
    'DfbsAgW',
    'zw52',
    'quDmsvrFu0rlxW',
    'tg9JywWGu0rlia',
    'vfrRC04',
    'y2T6tLm',
    'zw5ZDxjLu3rHCG',
    'AgfUzgXLq2XVCW',
    'A2LSBa',
    'ywTLihjLAMvJDa',
    'DgGG',
    'mJuYntz1CKnrCKe',
    'zNjVBq',
    'BI9QC29U',
    'igLZig1PC3nPBG',
    'zxjYB3i',
    'CffVsgu',
    'r0zwuxK',
    'Cgf0Aa',
    'yunbEMG',
    'Ag9grvy',
    'A1HuueG',
    'DgLTzxi',
    'yNvMzMvY',
    'svbdx0rjuG',
    'igf0ia',
    'zw5ZDxjLq29UBG',
    'swXLrNe',
    'Agv4',
    'y2XLyxi',
    'ChfQrgW',
    'EhbJ',
    'AxrLzcb3AxrOia',
    'DgvTChrZ',
    'D2LUmZi',
    'zNvUy3rPB24',
    'C29Tzq',
    'svbdigvYCM9Y',
    'C2vUzeHHBMrZAa',
    'svbdigHHBMrZAa',
    'CgvUzgLUz1jLCq',
    'mZqZCMftzvvT',
    'x1bbveG',
    'EgHHDxn0zwqU',
    'y2XVC2u',
    'zxnZ',
    'mta2nty5A3L5s2fT',
    'DhLWzq',
    'zxj0Eq',
    'y29Kzq',
    'EwvZ',
    'y29UzMLN',
    'revmrvrf',
    'AhH5AgW',
    'AeDQqxO',
    'qxbWBgLJyxrPBW',
    'BefkqNK',
    'mtCZntu2v1LewMzv',
    'x19LC01VzhvSzq',
    'ofrTqwPbrq',
    'tMfTzq',
    'y2XPzw50',
    'vLPgv0O',
    'C2v0',
    'zgvMAw5LuhjVCa',
    'EhbJrw5KCg9PBG',
    'zgvMyxvSDa',
    'y2XVC2vmB2nHBa',
    'svbdihrPBwvVDq',
    'ywXOB3n0',
    'igzHAwXLzcb0BW',
    'y3jLyxrLtg9Jyq',
    'CMvHzhLszwPLyW',
    'DgvK',
    'ig5VDcbHDMfPBa',
    'w3nKAY1PCgnDia',
    'AgfUzhnOywTLva',
    'CMvQzwn0',
    'zw5KCg9PBNq',
    'Cg5AvNG',
    'r0vu',
    'y29UzMLNugf0Aa',
    'y29Uy2f0',
    'uevsu0Ltvevova',
    'zM9YrwfJAa',
    'Bwv0Ag9K',
    'zgfYD2LU',
    'Dxn0zwqU',
    'CMvHzhLqCM9TAq',
    'mtK3nZzNzKHRzxu',
    'zcbIEsbJBgLLBG',
    'C3rKAw4',
    'zwn0zwq',
    'mta1mZe2mhbHvg5dCq',
    'tLnAruC',
    'Ahr0CdOVl2XVyW',
    'y2fSBeXVy2fSuW',
    'BwvZC2fNzq',
    'DgvZDa',
    'Cg9UC2vZ',
    'ntCWmtq3qxHtDM1g',
    'zw5ZDxjLq29UzG',
    'Aw5JBhvKzxm',
    'Dg9mB3DLCKnHCW',
    'AxnbCNjHEq',
    'z2v0',
    'CMfUzg9Tvvvjra',
  ];
  _0x4c11 = function () {
    return _0x7d5900;
  };
  return _0x4c11();
}
const getConnection = _0x51a872 => (
    connectionPool['has'](_0x51a872) ||
      connectionPool[_0x5a2bbf(0x222)](_0x51a872, new PersistentIpcConnection(_0x51a872)),
    connectionPool['get'](_0x51a872)
  ),
  resetConnection = _0x5780e8 => {
    const _0x258f3f = _0x5a2bbf,
      _0x1ca2e1 = connectionPool['get'](_0x5780e8);
    _0x1ca2e1 && (_0x1ca2e1['close'](), connectionPool[_0x258f3f(0x287)](_0x5780e8));
  };
async function callLocalSdkIpc(_0x472cbb, _0x3f2e9c) {
  const _0x5d3723 = _0x5a2bbf,
    _0x686faf = {
      IleFq: function (_0x2283f2, _0x13c94c) {
        return _0x2283f2 === _0x13c94c;
      },
      uStYm: function (_0x1795c6, _0x20dcfe) {
        return _0x1795c6(_0x20dcfe);
      },
      tPRhl: function (_0x111d33, _0x1f10fc) {
        return _0x111d33 == _0x1f10fc;
      },
      DHRGp: function (_0x3766f3, _0xc3825c) {
        return _0x3766f3(_0xc3825c);
      },
      ENyfM: function (_0x389cea, _0x36414e) {
        return _0x389cea(_0x36414e);
      },
      fQOMx: function (_0xdc0131, _0x1b8897) {
        return _0xdc0131(_0x1b8897);
      },
    };
  shouldLogIpc() &&
    console['error'](_0x5d3723(0x22e) + 'request', {
      method: _0x472cbb['method'],
      path: _0x472cbb[_0x5d3723(0x1f5)],
    });
  const _0x5eb8b1 = resolveConfigPath(_0x3f2e9c?.[_0x5d3723(0x234)]),
    _0x26eecf = _0x3f2e9c?.['timeoutMs'] ?? DEFAULT_TIMEOUT_MS,
    _0x578cc1 = loadConfig(_0x5eb8b1),
    _0x129108 = resolveHelperPath(_0x578cc1),
    _0x3c20b5 = !!(_0x129108 && fs_1[_0x5d3723(0x225)][_0x5d3723(0x24e)](_0x129108));
  if (
    isMacOs &&
    !shouldBypassHelper() &&
    (_0x686faf[_0x5d3723(0x1fe)](_0x578cc1[_0x5d3723(0x27a)], _0x5d3723(0x202)) ||
      (shouldForceHelper() && _0x3c20b5))
  )
    try {
      return await callViaHelper(_0x472cbb, _0x5eb8b1, _0x26eecf);
    } catch (_0x5ed9f1) {
      if (!allowSocketFallback() || !_0x686faf[_0x5d3723(0x1d9)](isHelperMissingError, _0x5ed9f1))
        throw _0x5ed9f1;
    }
  const _0x27d30b = {
      id: _0x686faf[_0x5d3723(0x1e3)](
        typeof crypto_1['default'][_0x5d3723(0x24d)],
        _0x5d3723(0x206)
      )
        ? crypto_1['default']['randomUUID']()
        : crypto_1[_0x5d3723(0x225)]
            ['randomByte' + 's'](0x21ef * 0x1 + -0x212d + -0xb2)
            [_0x5d3723(0x25e)](_0x5d3723(0x1ff)),
      request: _0x472cbb,
    },
    _0x7a4fa8 = SOCKET_RETRY_DELAYS_MS[_0x5d3723(0x265)] + (-0x16af * -0x1 + -0x21e0 + 0xb32);
  for (
    let _0x216521 = -0x1 * -0x1e34 + 0x1143 + -0x2f76;
    _0x216521 <= _0x7a4fa8;
    _0x216521 += 0x18c + -0xc28 * -0x3 + 0x1 * -0x2603
  ) {
    const _0xda9ae5 = _0x686faf['DHRGp'](getConnection, _0x5eb8b1);
    try {
      return await _0xda9ae5['send'](_0x27d30b, _0x26eecf);
    } catch (_0x4728a8) {
      if (
        isMacOs &&
        _0x3c20b5 &&
        _0x686faf['uStYm'](isSocketPermissionError, _0x4728a8) &&
        !shouldBypassHelper()
      )
        return await callViaHelper(_0x472cbb, _0x5eb8b1, _0x26eecf);
      const _0x3724a1 =
        _0x4728a8 instanceof Error
          ? _0x4728a8[_0x5d3723(0x244)]
          : _0x686faf[_0x5d3723(0x1e2)](String, _0x4728a8);
      if (!(shouldRetrySocket(_0x3724a1) && _0x216521 < _0x7a4fa8)) throw _0x4728a8;
      (_0x686faf[_0x5d3723(0x1e2)](resetConnection, _0x5eb8b1),
        await _0x686faf['fQOMx'](
          delay,
          SOCKET_RETRY_DELAYS_MS[_0x216521 - (-0x1caa * -0x1 + 0x1 * -0x2284 + 0x5db)] ??
            SOCKET_RETRY_DELAYS_MS['at'](-(-0x2453 * 0x1 + 0x1 * 0x95c + 0x1 * 0x1af8)) ??
            0x1779 + 0x53a + -0x1b * 0x105
        ));
    }
  }
  throw new Error(_0x5d3723(0x1e6) + 'IPC\x20retry\x20' + 'attempts\x20e' + _0x5d3723(0x20e));
}
function _0xf69a(_0x4de105, _0x35e8d6) {
  _0x4de105 = _0x4de105 - (-0x2f5 * -0x5 + 0x30b * 0xb + 0x33 * -0xe9);
  const _0x272a77 = _0x4c11();
  let _0x4f885e = _0x272a77[_0x4de105];
  if (_0xf69a['ljBybW'] === undefined) {
    var _0xa89781 = function (_0x282eaf) {
      const _0x56c459 = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789+/=';
      let _0x1fd477 = '',
        _0x10f0fa = '';
      for (
        let _0x15f95b = 0x2a3 * 0xd + 0x1053 + -0x86f * 0x6,
          _0x44fa02,
          _0x4371e2,
          _0xecee03 = -0x3 * -0xa11 + 0x10c + 0x1 * -0x1f3f;
        (_0x4371e2 = _0x282eaf['charAt'](_0xecee03++));
        ~_0x4371e2 &&
        ((_0x44fa02 =
          _0x15f95b % (-0xfcc + -0x3 * -0x6c7 + -0x485)
            ? _0x44fa02 * (0x563 + -0x2247 + 0x1d24) + _0x4371e2
            : _0x4371e2),
        _0x15f95b++ % (-0x50e + 0x526 * -0x1 + -0x147 * -0x8))
          ? (_0x1fd477 += String['fromCharCode'](
              (0x1 * 0x23db + -0x2e1 * -0xd + -0x4849) &
                (_0x44fa02 >>
                  ((-(-0x14cc + -0x2110 + 0x35de) * _0x15f95b) &
                    (0x1271 * -0x1 + 0x18c9 + -0x652 * 0x1)))
            ))
          : -0x181 * -0x7 + -0x315 * -0x5 + 0x19f0 * -0x1
      ) {
        _0x4371e2 = _0x56c459['indexOf'](_0x4371e2);
      }
      for (
        let _0x4a9be7 = 0xc6e + -0x2eb * 0x7 + -0x7ff * -0x1, _0x1b0715 = _0x1fd477['length'];
        _0x4a9be7 < _0x1b0715;
        _0x4a9be7++
      ) {
        _0x10f0fa +=
          '%' +
          ('00' +
            _0x1fd477['charCodeAt'](_0x4a9be7)['toString'](0x3 * 0x7cf + 0xbf1 * -0x1 + -0xb6c))[
            'slice'
          ](-(0x122a + -0x11d4 + 0x54 * -0x1));
      }
      return decodeURIComponent(_0x10f0fa);
    };
    ((_0xf69a['KSjLdB'] = _0xa89781), (_0xf69a['azDPOh'] = {}), (_0xf69a['ljBybW'] = !![]));
  }
  const _0x43dcca = _0x272a77[-0x10b * 0x19 + 0x185 * -0x16 + 0x3b81],
    _0x381147 = _0x4de105 + _0x43dcca,
    _0x39d4b7 = _0xf69a['azDPOh'][_0x381147];
  return (
    !_0x39d4b7
      ? ((_0x4f885e = _0xf69a['KSjLdB'](_0x4f885e)), (_0xf69a['azDPOh'][_0x381147] = _0x4f885e))
      : (_0x4f885e = _0x39d4b7),
    _0x4f885e
  );
}
function createLocalClient(_0x5df23f) {
  const _0x24dd9d = _0x5a2bbf,
    _0x4e877b = { pQoHe: _0x24dd9d(0x242) + _0x24dd9d(0x228) },
    _0x2176f5 = (0xf * -0x1a5 + -0xa5 * 0x5 + 0x1be4, exports['createIpcF' + 'etch'])(_0x5df23f),
    _0x177a0d = (0x1167 + -0x6ad * -0x2 + 0x1 * -0x1ec1,
    desktop_client_1['createDesk' + 'topClient'])({
      baseUrl: _0x4e877b[_0x24dd9d(0x1f3)],
      fetch: _0x2176f5,
    });
  return {
    GET: (_0x372b7e, _0x298226) => _0x177a0d['GET'](_0x372b7e, _0x298226),
    POST: (_0x2e9baf, _0x3f65fb) => _0x177a0d['POST'](_0x2e9baf, _0x3f65fb),
    PUT: (_0x191e97, _0x174cf4) => _0x177a0d[_0x24dd9d(0x1dc)](_0x191e97, _0x174cf4),
    PATCH: (_0x45ff9f, _0x542713) => _0x177a0d['PATCH'](_0x45ff9f, _0x542713),
    DELETE: (_0x2f3467, _0x2e4151) => _0x177a0d[_0x24dd9d(0x217)](_0x2f3467, _0x2e4151),
  };
}
exports['resolveLoc' + 'alSdkConfi' + 'gPath'] = resolveConfigPath;
