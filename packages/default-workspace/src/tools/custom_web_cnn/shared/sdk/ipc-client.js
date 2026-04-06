'use strict';
const _0xe422e = _0x4a01;
(function (_0x1a8e4b, _0x5464b7) {
  const _0x325d79 = _0x4a01,
    _0x3b2161 = _0x1a8e4b();
  while (!![]) {
    try {
      const _0x565ba5 =
        -parseInt(_0x325d79(0x179)) / (0x115 + 0x16b1 + -0x17c5) +
        (-parseInt(_0x325d79(0x169)) / (0x5 * -0xf7 + -0x3 * 0x801 + 0x11c * 0x1a)) *
          (-parseInt(_0x325d79(0x15a)) / (0x1 * -0xcf1 + -0x1a89 + 0x277d)) +
        (parseInt(_0x325d79(0x17a)) / (0x1951 + 0xe72 + -0x27bf)) *
          (parseInt(_0x325d79(0x19b)) / (-0xa * -0x1 + -0x127f + -0x5 * -0x3b2)) +
        (parseInt(_0x325d79(0x128)) / (-0x19 * -0xbc + -0x1f07 + -0x9 * -0x169)) *
          (parseInt(_0x325d79(0x18d)) / (0x220 * -0x7 + 0x114e + 0x29 * -0xf)) +
        (-parseInt(_0x325d79(0x127)) / (0x107e * 0x1 + -0x8e * -0x14 + -0x1b8e)) *
          (parseInt(_0x325d79(0x137)) / (0x1bc9 + 0x2152 + -0x3d12)) +
        parseInt(_0x325d79(0x199)) / (0x5 * 0x5ec + 0x1 * -0x311 + 0x1 * -0x1a81) +
        (-parseInt(_0x325d79(0x15c)) / (0x684 + -0x100 * -0x13 + -0x1979)) *
          (parseInt(_0x325d79(0x100)) / (-0xe62 * -0x1 + -0x61 * 0x39 + 0x743));
      if (_0x565ba5 === _0x5464b7) break;
      else _0x3b2161['push'](_0x3b2161['shift']());
    } catch (_0x1e719d) {
      _0x3b2161['push'](_0x3b2161['shift']());
    }
  }
})(_0x510f, -0x2 * 0xa8f31 + -0x20 * -0xa94f + -0x6 * -0x1c67a);
var __importDefault =
  (this && this[_0xe422e(0x186) + 'fault']) ||
  function (_0x40900f) {
    return _0x40900f && _0x40900f['__esModule'] ? _0x40900f : { default: _0x40900f };
  };
(Object[_0xe422e(0x108) + 'erty'](exports, _0xe422e(0x11c), {
  value: !(-0x1 * -0x1ac7 + 0x7cc + -0x2293),
}),
  (exports['resolveLoc' + 'alSdkConfi' + 'gPath'] =
    exports[_0xe422e(0x151) + 'SdkIpcConn' + _0xe422e(0x1a3)] =
    exports[_0xe422e(0x132) + _0xe422e(0x12c)] =
      void (-0x1 * 0x26cb + 0x1 * -0xc44 + 0x1 * 0x330f)),
  (exports['callLocalS' + 'dkIpc'] = callLocalSdkIpc),
  (exports[_0xe422e(0x160) + _0xe422e(0xfe)] = createLocalClient));
const crypto_1 = __importDefault(require('crypto')),
  fs_1 = __importDefault(require('fs')),
  net_1 = __importDefault(require(_0xe422e(0x10e))),
  os_1 = __importDefault(require('os')),
  path_1 = __importDefault(require(_0xe422e(0x134))),
  child_process_1 = require('child_proc' + _0xe422e(0x156)),
  desktop_client_1 = require('./desktop-' + _0xe422e(0x1a2)),
  withWindowsHide = _0x534191 =>
    process['platform'] !== _0xe422e(0x1a0) || typeof _0x534191['windowsHid' + 'e'] == 'boolean'
      ? _0x534191
      : { ..._0x534191, windowsHide: !(-0x1c1c + -0x2529 + 0x4145) },
  DEFAULT_TIMEOUT_MS = -0x5 * -0x2bca9861 + -0x9448d4e9 * -0x1 + -0xef3dcecf,
  HANDSHAKE_TYPE = 'handshake',
  HANDSHAKE_TIMEOUT_MS = 0x1cd9 * -0x2 + 0x3011 + 0x325 * 0xd,
  resolveUserDataPath = () => {
    const _0x5719c3 = _0xe422e,
      _0x373202 = {
        aZoLY: function (_0x3b4030, _0x9231b7) {
          return _0x3b4030 === _0x9231b7;
        },
        yphJo: 'win32',
      },
      _0x1387c3 = process['env']['AGLIT_USER' + _0x5719c3(0x1b9)];
    if (_0x1387c3)
      return _0x1387c3['startsWith']('~/')
        ? path_1['default'][_0x5719c3(0x140)](
            os_1['default'][_0x5719c3(0x118)](),
            _0x1387c3['slice'](-0x24dc + -0xb * -0x8f + 0x1eb9)
          )
        : _0x1387c3['startsWith']('~')
          ? path_1['default'][_0x5719c3(0x140)](
              os_1['default'][_0x5719c3(0x118)](),
              _0x1387c3[_0x5719c3(0x16b)](-0x13dd + 0x10c * 0x1d + -0xa7e)
            )
          : _0x1387c3;
    const _0xb75e1c = 'Aglit\x20AI';
    return _0x373202['aZoLY'](process['platform'], _0x5719c3(0x141))
      ? path_1[_0x5719c3(0x191)]['join'](
          os_1[_0x5719c3(0x191)][_0x5719c3(0x118)](),
          'Library',
          'Applicatio' + _0x5719c3(0x12e),
          _0xb75e1c
        )
      : process[_0x5719c3(0x197)] === _0x373202['yphJo']
        ? path_1[_0x5719c3(0x191)][_0x5719c3(0x140)](
            process['env']['APPDATA'] ||
              path_1[_0x5719c3(0x191)]['join'](
                os_1['default'][_0x5719c3(0x118)](),
                'AppData',
                _0x5719c3(0x153)
              ),
            _0xb75e1c
          )
        : path_1[_0x5719c3(0x191)]['join'](
            os_1[_0x5719c3(0x191)][_0x5719c3(0x118)](),
            _0x5719c3(0x1b0),
            _0xb75e1c
          );
  },
  resolveConfigPath = _0xc8cd56 => {
    const _0x16c741 = _0xe422e;
    if (_0xc8cd56 && _0xc8cd56['trim']())
      return path_1[_0x16c741(0x191)][_0x16c741(0x10b)](_0xc8cd56[_0x16c741(0x104)]());
    const _0x4d47c7 =
      process['env'][_0x16c741(0x107) + 'IPC_DIR']?.[_0x16c741(0x104)]() ||
      path_1[_0x16c741(0x191)][_0x16c741(0x140)](resolveUserDataPath(), 'ipc');
    return path_1['default']['join'](_0x4d47c7, _0x16c741(0x123) + 'on');
  },
  loadConfig = _0x5c01b6 => {
    const _0xe741b4 = _0xe422e,
      _0x3b99d8 = {
        QRwzK: _0xe741b4(0x15d),
        slbnI:
          'Local\x20SDK\x20' +
          'IPC\x20config' +
          _0xe741b4(0x19c) +
          'g\x20endpoint' +
          _0xe741b4(0x162),
      },
      _0x16b63a = resolveConfigPath(_0x5c01b6);
    if (!fs_1['default']['existsSync'](_0x16b63a))
      throw new Error(
        'Local\x20SDK\x20' +
          'IPC\x20config' +
          '\x20not\x20found' +
          '\x20at\x20' +
          _0x16b63a +
          (_0xe741b4(0x12a) + _0xe741b4(0x106) + _0xe741b4(0x1a9))
      );
    const _0x340cd4 = fs_1['default']['readFileSy' + 'nc'](_0x16b63a, _0x3b99d8['QRwzK']),
      _0x38f01e = JSON[_0xe741b4(0x125)](_0x340cd4);
    if (
      !(
        _0x38f01e?.['transport'] === 'xpc' ||
        !!(
          _0x38f01e?.['xpcService' + _0xe741b4(0x187)] ||
          _0x38f01e?.[_0xe741b4(0x165) + 'tPath'] ||
          _0x38f01e?.[_0xe741b4(0x14d)]
        )
      ) &&
      (!_0x38f01e?.[_0xe741b4(0x119)] || !_0x38f01e?.['token'])
    )
      throw new Error(_0x3b99d8[_0xe741b4(0x1b6)]);
    return _0x38f01e;
  },
  buildResponse = (_0x29b74d, _0xd2375 = 0x1c7d + -0x914 + 0xfb * -0x13) => {
    const _0x9e86fd = _0xe422e,
      _0x1c7910 =
        _0x29b74d === void (0x6b3 * -0x1 + 0xaa9 * -0x1 + -0x65 * -0x2c)
          ? ''
          : JSON['stringify'](_0x29b74d);
    return new Response(_0x1c7910, {
      status: _0xd2375,
      headers: { 'content-type': _0x9e86fd(0x1b4) + _0x9e86fd(0x174) },
    });
  },
  normalizeHeaders = _0x39d6e0 => {
    const _0x1982c8 = _0xe422e;
    if (!_0x39d6e0) return {};
    if (Array['isArray'](_0x39d6e0))
      return _0x39d6e0[_0x1982c8(0x1a4)](
        (_0x5e70b5, [_0xda30d1, _0x4f839a]) => (
          (_0x5e70b5[_0xda30d1['toLowerCas' + 'e']()] = String(_0x4f839a)),
          _0x5e70b5
        ),
        {}
      );
    if (_0x39d6e0 instanceof Headers) {
      const _0x383318 = {};
      return (
        _0x39d6e0['forEach']((_0x5f299c, _0x580cfb) => {
          _0x383318[_0x580cfb['toLowerCas' + 'e']()] = _0x5f299c;
        }),
        _0x383318
      );
    }
    return Object['keys'](_0x39d6e0)[_0x1982c8(0x1a4)](
      (_0x1b51d0, _0xb4e124) => (
        (_0x1b51d0[_0xb4e124[_0x1982c8(0x198) + 'e']()] = String(_0x39d6e0[_0xb4e124])),
        _0x1b51d0
      ),
      {}
    );
  },
  parseRequestBody = async (_0x256243, _0x2c5ba0) => {
    const _0x3bb44e = _0xe422e,
      _0xa05d05 = {
        khFCa: function (_0x5b1b87, _0x55d571) {
          return _0x5b1b87 != _0x55d571;
        },
      };
    if (_0xa05d05[_0x3bb44e(0x1bb)](_0x256243, null))
      return typeof _0x256243 == 'string'
        ? (_0x2c5ba0['content-ty' + 'pe'] ?? '')['includes'](_0x3bb44e(0x1b4) + 'n/json')
          ? JSON[_0x3bb44e(0x125)](_0x256243)
          : _0x256243
        : _0x256243 instanceof Uint8Array
          ? Buffer[_0x3bb44e(0x10a)](_0x256243)[_0x3bb44e(0x194)]('base64')
          : _0x256243;
  },
  isMacOs = process[_0xe422e(0x197)] === _0xe422e(0x141),
  shouldBypassHelper = () => {
    const _0x4e9227 = _0xe422e,
      _0x2917bc = {
        xnifZ: function (_0xd38cae, _0x2fca47) {
          return _0xd38cae === _0x2fca47;
        },
        spdAy: _0x4e9227(0x161),
        DUUnb: _0x4e9227(0x10d),
      },
      _0x1578fd = ('' + (process['env'][_0x4e9227(0x107) + _0x4e9227(0x18a)] ?? ''))
        ['trim']()
        [_0x4e9227(0x198) + 'e']();
    return (
      _0x2917bc['xnifZ'](_0x1578fd, '1') ||
      _0x2917bc['xnifZ'](_0x1578fd, _0x2917bc[_0x4e9227(0x154)]) ||
      _0x1578fd === _0x2917bc[_0x4e9227(0x17c)]
    );
  },
  shouldForceHelper = () => {
    const _0x1c066b = _0xe422e,
      _0x3a8a1f = {
        McazW: function (_0x1dce89, _0x11f32d) {
          return _0x1dce89 === _0x11f32d;
        },
        YrJVZ: function (_0x1c996c, _0x3ab9c9) {
          return _0x1c996c === _0x3ab9c9;
        },
      },
      _0x39a8a5 = ('' + (process[_0x1c066b(0x148)]['AGLIT_SDK_' + 'FORCE_HELP' + 'ER'] ?? ''))
        ['trim']()
        [_0x1c066b(0x198) + 'e']();
    return (
      _0x3a8a1f[_0x1c066b(0x1b5)](_0x39a8a5, '1') ||
      _0x39a8a5 === _0x1c066b(0x161) ||
      _0x3a8a1f['YrJVZ'](_0x39a8a5, 'yes')
    );
  },
  resolveHelperPath = _0x5b2419 => {
    const _0xc5062e = _0xe422e,
      _0x577a0f =
        process[_0xc5062e(0x148)]['AGLIT_SDK_' + 'IPC_HELPER' + _0xc5062e(0x193)]?.['trim']();
    return (
      _0x577a0f ||
      (_0x5b2419[_0xc5062e(0x14d)] && _0x5b2419['helperPath'][_0xc5062e(0x104)]()
        ? _0x5b2419[_0xc5062e(0x14d)][_0xc5062e(0x104)]()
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
  shouldRetryHelper = _0x8dfc84 =>
    HELPER_RETRYABLE_PATTERNS['some'](_0x32cdbe => _0x32cdbe[_0xe422e(0x1bc)](_0x8dfc84)),
  HELPER_AUTH_FAILURE_PATTERNS = [/unauthorized/i, /invalid token/i, /handshake rejected/i],
  shouldRestartHelper = _0x86283 =>
    HELPER_AUTH_FAILURE_PATTERNS['some'](_0x58b316 => _0x58b316['test'](_0x86283)),
  delay = _0xacf70b => new Promise(_0x22c08 => setTimeout(_0x22c08, _0xacf70b));
class PersistentHelper {
  constructor(_0x347a59, _0x263a04) {
    const _0x570405 = _0xe422e;
    ((this['child'] = null),
      (this[_0x570405(0x1ba) + 'uests'] = new Map()),
      (this['buffer'] = ''),
      (this['readyPromi' + 'se'] = null),
      (this['maxStartAt' + _0x570405(0x173)] = 0x2412 + -0x1 * 0x950 + -0x1abf),
      (this['helperPath'] = _0x347a59),
      (this[_0x570405(0x147)] = _0x263a04));
  }
  ['ensureStar' + 'ted']() {
    const _0xe7a882 = _0xe422e,
      _0x35f617 = {
        VHzcr: function (_0x113416, _0x4c469e) {
          return _0x113416(_0x4c469e);
        },
        nXFWr: _0xe7a882(0x15d),
        Bxifs: 'data',
        qAufZ: 'error',
      };
    return this['readyPromi' + 'se']
      ? this['readyPromi' + 'se']
      : ((this['readyPromi' + 'se'] = new Promise((_0x59c259, _0x2049c3) => {
          const _0x5bd3cf = _0xe7a882;
          ((this[_0x5bd3cf(0x18b) + 've'] = _0x59c259),
            (this['readyRejec' + 't'] = _0x2049c3),
            (this[_0x5bd3cf(0x11b)] = (0x113b + -0x2659 * 0x1 + 0x151e,
            child_process_1[_0x5bd3cf(0x126)])(
              this[_0x5bd3cf(0x14d)],
              [_0x5bd3cf(0x114) + 'nt'],
              _0x35f617['VHzcr'](withWindowsHide, {
                stdio: ['pipe', _0x5bd3cf(0x13a), _0x5bd3cf(0x13a)],
              })
            )),
            this['child'][_0x5bd3cf(0xf7)]?.['setEncodin' + 'g'](_0x35f617[_0x5bd3cf(0x19d)]),
            this['child']['stdout']?.['on'](_0x5bd3cf(0x192), _0xc899e9 =>
              this[_0x5bd3cf(0x1ae)](_0xc899e9)
            ),
            this[_0x5bd3cf(0x11b)][_0x5bd3cf(0x109)]?.['on'](_0x35f617[_0x5bd3cf(0x1b7)], () => {}),
            this['child']['on'](_0x35f617['qAufZ'], _0x43884c => {
              const _0x8038c6 = _0x5bd3cf;
              this[_0x8038c6(0x1b8) + 'r'](_0x43884c);
            }),
            this['child']['on'](_0x5bd3cf(0x182), _0x559ffa => {
              this['handleClos' + 'e'](_0x559ffa);
            }));
        })),
        this['readyPromi' + 'se']);
  }
  [_0xe422e(0x1ae)](_0x40b4f4) {
    const _0xfddee2 = _0xe422e;
    this['buffer'] += _0x40b4f4;
    const _0x215534 = this['buffer'][_0xfddee2(0x14f)]('\x0a');
    this['buffer'] = _0x215534[_0xfddee2(0x11f)]() ?? '';
    for (const _0x29bc75 of _0x215534)
      if (_0x29bc75[_0xfddee2(0x104)]())
        try {
          const _0x98650 = JSON['parse'](_0x29bc75);
          if (_0x98650[_0xfddee2(0x158)] === !(0x22f2 + -0xd4f + 0x1d * -0xbf)) {
            this['readyResol' + 've']?.();
            continue;
          }
          const _0x9e7e4b = _0x98650['id'];
          if (!_0x9e7e4b) continue;
          const _0x4287e7 = this['pendingReq' + 'uests']['get'](_0x9e7e4b);
          if (!_0x4287e7) continue;
          (clearTimeout(_0x4287e7['timer']),
            this['pendingReq' + 'uests'][_0xfddee2(0x136)](_0x9e7e4b),
            _0x98650['ok'] === !(0x8 * -0x33d + -0x3 * 0x4ff + 0x1e * 0x15d)
              ? _0x4287e7[_0xfddee2(0x196)](
                  new Error(_0x98650['error'] || _0xfddee2(0x152) + _0xfddee2(0x170) + 'ror')
                )
              : _0x4287e7[_0xfddee2(0x10b)](_0x98650['result']));
        } catch {}
  }
  ['handleErro' + 'r'](_0x4d06b2) {
    const _0x386aa2 = _0xe422e;
    this[_0x386aa2(0x103)](_0x4d06b2);
  }
  ['handleClos' + 'e'](_0x5ed1f8) {
    const _0x4f6126 = _0xe422e;
    this['cleanup'](
      new Error('Persistent' + '\x20helper\x20ex' + _0x4f6126(0x116) + _0x4f6126(0x14a) + _0x5ed1f8)
    );
  }
  [_0xe422e(0x103)](_0x39a3be) {
    const _0x1824da = _0xe422e;
    (this[_0x1824da(0x14c) + 't']?.(_0x39a3be),
      (this[_0x1824da(0x177) + 'se'] = null),
      (this['readyResol' + 've'] = void (0x2403 + -0x658 * -0x1 + -0x7 * 0x60d)),
      (this[_0x1824da(0x14c) + 't'] = void (-0x156f + -0x2 * 0x933 + 0x27d5)));
    for (const _0x2dc7ff of this[_0x1824da(0x1ba) + _0x1824da(0x11e)]['values']())
      (clearTimeout(_0x2dc7ff[_0x1824da(0x13f)]), _0x2dc7ff[_0x1824da(0x196)](_0x39a3be));
    (this['pendingReq' + _0x1824da(0x11e)][_0x1824da(0x17e)](),
      this[_0x1824da(0x11b)] &&
        (this[_0x1824da(0x11b)][_0x1824da(0x15f)](), (this['child'] = null)));
  }
  async [_0xe422e(0xf6)](_0x1d4934, _0x368a09) {
    const _0x52bb06 = _0xe422e,
      _0x15ed1b = {
        AEQpE: function (_0x2194b7, _0x56d439) {
          return _0x2194b7(_0x56d439);
        },
        GuLkV: function (_0x559884, _0x481c32, _0x4b80ff) {
          return _0x559884(_0x481c32, _0x4b80ff);
        },
        JeIxI: 'Persistent' + '\x20helper\x20no' + 't\x20availabl' + 'e',
      };
    for (
      let _0x1fda2a = -0x8ed + -0xed2 + 0x17bf;
      _0x1fda2a < this[_0x52bb06(0x14b) + 'tempts'];
      _0x1fda2a++
    )
      try {
        await this['ensureStar' + _0x52bb06(0xf0)]();
        break;
      } catch (_0x27ce70) {
        if (
          _0x1fda2a ===
          this[_0x52bb06(0x14b) + _0x52bb06(0x173)] - (-0x1065 * -0x1 + 0x1 * 0xa22 + 0xe * -0x1e5)
        )
          throw _0x27ce70;
        await delay(
          (-0x1 * 0x5ef + -0x1093 + 0x16e6) * (_0x1fda2a + (-0x7 * 0x233 + 0x22c3 + -0x135d))
        );
      }
    if (!this[_0x52bb06(0x11b)]?.[_0x52bb06(0x149)]) throw new Error(_0x15ed1b['JeIxI']);
    const _0x429fe2 = crypto_1['default']['randomUUID']();
    return new Promise((_0x1f7263, _0x1c9f76) => {
      const _0x1ff032 = _0x52bb06,
        _0x35d91d = _0x15ed1b['GuLkV'](
          setTimeout,
          () => {
            const _0x5e7b94 = _0x4a01;
            (this['pendingReq' + _0x5e7b94(0x11e)][_0x5e7b94(0x136)](_0x429fe2),
              _0x15ed1b['AEQpE'](
                _0x1c9f76,
                new Error(
                  _0x5e7b94(0x152) +
                    '\x20helper\x20ti' +
                    _0x5e7b94(0x16a) +
                    'r\x20' +
                    _0x368a09 +
                    'ms'
                )
              ));
          },
          _0x368a09
        );
      this[_0x1ff032(0x1ba) + 'uests'][_0x1ff032(0x166)](_0x429fe2, {
        resolve: _0x1f7263,
        reject: _0x1c9f76,
        timer: _0x35d91d,
      });
      const _0x4d7a4c = JSON['stringify']({
        id: _0x429fe2,
        configPath: this['configPath'],
        timeoutMs: _0x368a09,
        request: _0x1d4934,
      });
      this[_0x1ff032(0x11b)]['stdin'][_0x1ff032(0x1b1)](_0x4d7a4c + '\x0a');
    });
  }
  [_0xe422e(0x139)]() {
    const _0x15b316 = _0xe422e;
    this[_0x15b316(0x103)](new Error(_0x15b316(0x19f) + 'troyed'));
  }
}
function _0x4a01(_0x42589e, _0x47107f) {
  _0x42589e = _0x42589e - (-0x15ce + 0x43 * -0xb + 0x199d);
  const _0x3b449a = _0x510f();
  let _0x4d74fb = _0x3b449a[_0x42589e];
  if (_0x4a01['MzGoGe'] === undefined) {
    var _0x507662 = function (_0x11671b) {
      const _0x169e98 = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789+/=';
      let _0x3bd0e4 = '',
        _0x2908ed = '';
      for (
        let _0x35b612 = 0x1 * 0xa68 + -0x1694 * 0x1 + 0xc2c,
          _0x230cdf,
          _0x3ae06c,
          _0x5d3766 = 0x5 * 0xac + 0x9be + -0xd1a;
        (_0x3ae06c = _0x11671b['charAt'](_0x5d3766++));
        ~_0x3ae06c &&
        ((_0x230cdf =
          _0x35b612 % (0x2e * -0xb8 + 0x19a8 + -0x5 * -0x17c)
            ? _0x230cdf * (0x1 * -0x1d57 + -0x1 * 0x1a0f + -0x1a3 * -0x22) + _0x3ae06c
            : _0x3ae06c),
        _0x35b612++ % (-0x1 * -0x16f3 + 0x1d85 + -0x3474))
          ? (_0x3bd0e4 += String['fromCharCode'](
              (-0x25f6 + 0x26de * 0x1 + -0x1 * -0x17) &
                (_0x230cdf >>
                  ((-(0x4c * 0x1f + 0x1d1e + -0x2650) * _0x35b612) &
                    (-0x198 + -0x7 * 0x233 + 0x41 * 0x43)))
            ))
          : 0xe41 * 0x1 + -0x12 * -0x1e6 + -0x21b * 0x17
      ) {
        _0x3ae06c = _0x169e98['indexOf'](_0x3ae06c);
      }
      for (
        let _0x1059d9 = 0x239 + 0x7 * 0x33 + -0x1 * 0x39e, _0x43fc84 = _0x3bd0e4['length'];
        _0x1059d9 < _0x43fc84;
        _0x1059d9++
      ) {
        _0x2908ed +=
          '%' +
          ('00' + _0x3bd0e4['charCodeAt'](_0x1059d9)['toString'](-0x2639 + -0xdeb + 0x3434))[
            'slice'
          ](-(0x3 * -0x32f + 0xbc7 + -0x238));
      }
      return decodeURIComponent(_0x2908ed);
    };
    ((_0x4a01['IHUqaf'] = _0x507662), (_0x4a01['yDYOyq'] = {}), (_0x4a01['MzGoGe'] = !![]));
  }
  const _0x296af9 = _0x3b449a[-0x43 * 0x3b + -0x2 * 0x793 + 0x29 * 0xbf],
    _0x2f4d54 = _0x42589e + _0x296af9,
    _0x4212a7 = _0x4a01['yDYOyq'][_0x2f4d54];
  return (
    !_0x4212a7
      ? ((_0x4d74fb = _0x4a01['IHUqaf'](_0x4d74fb)), (_0x4a01['yDYOyq'][_0x2f4d54] = _0x4d74fb))
      : (_0x4d74fb = _0x4212a7),
    _0x4d74fb
  );
}
const persistentHelpers = new Map(),
  getPersistentHelper = (_0x58098c, _0x4f1db3) => {
    const _0x5dc13e = _0xe422e,
      _0x29d97e = _0x58098c + ':' + _0x4f1db3;
    return (
      persistentHelpers[_0x5dc13e(0xf2)](_0x29d97e) ||
        persistentHelpers[_0x5dc13e(0x166)](_0x29d97e, new PersistentHelper(_0x58098c, _0x4f1db3)),
      persistentHelpers[_0x5dc13e(0x10f)](_0x29d97e)
    );
  },
  resetPersistentHelper = (_0x235c27, _0x43bd1a) => {
    const _0xcd55dc = _0xe422e,
      _0x8492a3 = _0x235c27 + ':' + _0x43bd1a,
      _0x4c0465 = persistentHelpers['get'](_0x8492a3);
    _0x4c0465 && (_0x4c0465[_0xcd55dc(0x139)](), persistentHelpers[_0xcd55dc(0x136)](_0x8492a3));
  },
  runHelperOnce = async (_0x5b1ff4, _0x3aea59, _0x254074) =>
    new Promise((_0x144dea, _0x34d2be) => {
      const _0x3c69ae = _0xe422e,
        _0x1624f9 = {
          bgSXR: _0x3c69ae(0x155),
          ABQMT: function (_0x56e046, _0x11beed) {
            return _0x56e046(_0x11beed);
          },
          IRNcs: function (_0x43bab2, _0x579540) {
            return _0x43bab2(_0x579540);
          },
          lBdnW: 'utf8',
          SYhuS: function (_0x30aa7b, _0x5d6b3f) {
            return _0x30aa7b === _0x5d6b3f;
          },
          BVarj: function (_0x4a6efe, _0x548e1f) {
            return _0x4a6efe === _0x548e1f;
          },
          PPAag:
            _0x3c69ae(0x190) + 'IPC\x20helper' + '\x20returned\x20' + _0x3c69ae(0x117) + 'sponse',
          XWCFL: 'pipe',
          KHHTB: _0x3c69ae(0x192),
        },
        _0x140931 = (-0xff0 * -0x1 + 0x5bc + -0x56b * 0x4, child_process_1[_0x3c69ae(0x126)])(
          _0x5b1ff4,
          [],
          withWindowsHide({ stdio: [_0x1624f9['XWCFL'], 'pipe', 'pipe'] })
        ),
        _0x525aa6 = [],
        _0x124137 = [];
      let _0x4a1b4c = !(0xe04 + 0x1fc * 0x1 + -0xfff);
      const _0xc3094d = _0x23920e => {
          _0x4a1b4c || ((_0x4a1b4c = !(0xa43 + 0x3b * 0x97 + -0xb44 * 0x4)), _0x144dea(_0x23920e));
        },
        _0xf96e9b = setTimeout(() => {
          const _0x3b4f1a = _0x3c69ae;
          (_0x140931['kill'](_0x1624f9['bgSXR']),
            _0x1624f9[_0x3b4f1a(0x143)](_0xc3094d, {
              ok: !(-0x37d + -0x2107 + 0x2485),
              error:
                _0x3b4f1a(0x190) +
                'IPC\x20helper' +
                '\x20timeout\x20a' +
                'fter\x20' +
                _0x254074 +
                'ms',
              retryable: !(-0x254b + -0x15ba + 0x3b05),
            }));
        }, _0x254074);
      if (
        !_0x140931[_0x3c69ae(0xf7)] ||
        !_0x140931[_0x3c69ae(0x109)] ||
        !_0x140931[_0x3c69ae(0x149)]
      ) {
        (clearTimeout(_0xf96e9b),
          _0x140931[_0x3c69ae(0x15f)]('SIGKILL'),
          _0xc3094d({
            ok: !(-0xd58 + -0x56e * 0x4 + 0x2311),
            error:
              _0x3c69ae(0x190) +
              'IPC\x20helper' +
              '\x20failed\x20to' +
              _0x3c69ae(0x15e) +
              'e\x20stdio\x20pi' +
              _0x3c69ae(0x164),
            retryable: !(-0x1 * -0x167c + -0x1ecd + 0x851),
          }));
        return;
      }
      (_0x140931['stdout']['on'](_0x1624f9['KHHTB'], _0x53d920 => {
        _0x525aa6['push'](Buffer['from'](_0x53d920));
      }),
        _0x140931[_0x3c69ae(0x109)]['on'](_0x1624f9[_0x3c69ae(0x1a6)], _0x3b5256 => {
          const _0x243e50 = _0x3c69ae;
          _0x124137[_0x243e50(0x101)](Buffer[_0x243e50(0x10a)](_0x3b5256));
        }),
        _0x140931['on']('error', _0x15eab8 => {
          const _0x4ed0c5 = _0x3c69ae;
          (_0x1624f9[_0x4ed0c5(0xfb)](clearTimeout, _0xf96e9b), _0x34d2be(_0x15eab8));
        }),
        _0x140931['on']('close', _0x4abe5c => {
          const _0xc552da = _0x3c69ae;
          _0x1624f9[_0xc552da(0x143)](clearTimeout, _0xf96e9b);
          const _0x10ba73 = Buffer['concat'](_0x525aa6)
              ['toString'](_0x1624f9['lBdnW'])
              [_0xc552da(0x104)](),
            _0x47ec69 = Buffer[_0xc552da(0xfc)](_0x124137)['toString']('utf8')[_0xc552da(0x104)]();
          if (!_0x10ba73) {
            const _0x373088 = _0x47ec69 ? ':\x20' + _0x47ec69 : '';
            _0xc3094d({
              ok: _0x1624f9['SYhuS'](_0x4abe5c, -0x1 * -0x1e2f + -0xa * 0x33b + 0x21f),
              exitCode: _0x4abe5c,
              error: _0x1624f9['SYhuS'](_0x4abe5c, 0xfec + -0xd6b + -0x281)
                ? void (0xd + 0x3 * 0x17e + 0x1 * -0x487)
                : _0xc552da(0x190) +
                  'IPC\x20helper' +
                  _0xc552da(0x178) +
                  'th\x20' +
                  _0x4abe5c +
                  _0x373088,
              stderr: _0x47ec69,
            });
            return;
          }
          try {
            const _0x40d086 = JSON['parse'](_0x10ba73);
            if (_0x1624f9['BVarj'](_0x40d086?.['ok'], !(0x1afb + -0xec5 + -0xc35))) {
              _0xc3094d({
                ok: !(-0x5c6 * 0x1 + -0x10eb + 0x16b2),
                error:
                  _0x40d086?.[_0xc552da(0xf9)] ||
                  'Local\x20SDK\x20' + 'IPC\x20helper' + '\x20error',
                retryable: !!_0x40d086?.[_0xc552da(0x163)],
                stdout: _0x10ba73,
                stderr: _0x47ec69,
                exitCode: _0x4abe5c,
              });
              return;
            }
            _0xc3094d({
              ok: !(-0x1fe0 + -0x19 * 0xcc + 0x11 * 0x30c),
              result: _0x40d086?.['result'],
              stdout: _0x10ba73,
              stderr: _0x47ec69,
              exitCode: _0x4abe5c,
            });
          } catch {
            _0xc3094d({
              ok: !(-0x19 * 0x11 + -0x16 * -0xdc + -0x113e),
              error: _0x1624f9['PPAag'],
              stdout: _0x10ba73,
              stderr: _0x47ec69,
              exitCode: _0x4abe5c,
            });
          }
        }),
        _0x140931['stdin'][_0x3c69ae(0x1b1)](_0x3aea59),
        _0x140931['stdin']['end']());
    }),
  usePersistentHelper = () => {
    const _0x1d3b80 = _0xe422e,
      _0x1590e1 = {
        eTJNT: function (_0x138588, _0x439f33) {
          return _0x138588 === _0x439f33;
        },
        dRXPu: 'true',
      },
      _0x42a327 = ('' +
        (process[_0x1d3b80(0x148)]['AGLIT_SDK_' + 'PERSISTENT' + _0x1d3b80(0x1bd)] ?? '1'))
        [_0x1d3b80(0x104)]()
        ['toLowerCas' + 'e']();
    return (
      _0x42a327 === '1' ||
      _0x1590e1[_0x1d3b80(0x129)](_0x42a327, _0x1590e1[_0x1d3b80(0x11d)]) ||
      _0x1590e1['eTJNT'](_0x42a327, _0x1d3b80(0x10d))
    );
  },
  callViaHelper = async (_0x3669f3, _0x53b081, _0x2ed21d) => {
    const _0x10861d = _0xe422e,
      _0x333eca = {
        nLklw: function (_0x230520) {
          return _0x230520();
        },
        yWUsz: function (_0xf2ab8, _0x39b59d) {
          return _0xf2ab8 instanceof _0x39b59d;
        },
        EyyEK: function (_0x577404, _0x457efb) {
          return _0x577404(_0x457efb);
        },
        CvoNZ: function (_0x206f0e, _0x1f75c3, _0x31c612) {
          return _0x206f0e(_0x1f75c3, _0x31c612);
        },
        mPoEu: function (_0x4907f0, _0x51f98d) {
          return _0x4907f0 <= _0x51f98d;
        },
        rNEZZ: function (_0x39b55d, _0x506fe5, _0x4b967e, _0x1190e0) {
          return _0x39b55d(_0x506fe5, _0x4b967e, _0x1190e0);
        },
        WpfgD: _0x10861d(0x183),
        dAkkZ: function (_0x406060, _0x2752ae) {
          return _0x406060(_0x2752ae);
        },
        xBYcf: function (_0x4cfd5c, _0xd3467f) {
          return _0x4cfd5c < _0xd3467f;
        },
      },
      _0x192857 = loadConfig(_0x53b081),
      _0x557369 = resolveHelperPath(_0x192857);
    if (!_0x557369 || !fs_1[_0x10861d(0x191)]['existsSync'](_0x557369))
      throw new Error('Local\x20SDK\x20' + _0x10861d(0xee) + _0x10861d(0xef) + _0x10861d(0x113));
    if (_0x333eca[_0x10861d(0x13b)](usePersistentHelper)) {
      const _0x271083 = getPersistentHelper(_0x557369, _0x53b081);
      try {
        return await _0x271083[_0x10861d(0xf6)](_0x3669f3, _0x2ed21d);
      } catch (_0x1f7506) {
        const _0x212da3 = _0x333eca['yWUsz'](_0x1f7506, Error)
          ? _0x1f7506[_0x10861d(0x189)]
          : String(_0x1f7506);
        if (_0x333eca[_0x10861d(0x17f)](shouldRestartHelper, _0x212da3))
          return (
            resetPersistentHelper(_0x557369, _0x53b081),
            await _0x333eca[_0x10861d(0xff)](getPersistentHelper, _0x557369, _0x53b081)[
              _0x10861d(0xf6)
            ](_0x3669f3, _0x2ed21d)
          );
        throw _0x1f7506;
      }
    }
    const _0x236db2 = 0x41d + 0x511 * -0x2 + 0x60a,
      _0x63c487 = JSON['stringify']({
        configPath: _0x53b081,
        timeoutMs: _0x2ed21d,
        request: _0x3669f3,
      });
    for (
      let _0x462f91 = -0x2417 + -0x1515 + 0x392d;
      _0x333eca[_0x10861d(0x115)](_0x462f91, _0x236db2);
      _0x462f91 += -0x935 * 0x3 + -0xc8 * -0x28 + -0x3a0
    ) {
      const _0x327f66 = await _0x333eca[_0x10861d(0x176)](
        runHelperOnce,
        _0x557369,
        _0x63c487,
        _0x2ed21d
      );
      if (_0x327f66['ok']) return _0x327f66[_0x10861d(0x130)];
      const _0x39c399 = [
        _0x327f66[_0x10861d(0xf9)] || _0x10861d(0x190) + _0x10861d(0xee) + '\x20error',
        _0x327f66[_0x10861d(0x109)] ? 'stderr:\x20' + _0x327f66['stderr'] : '',
        _0x327f66[_0x10861d(0xf7)] ? 'stdout:\x20' + _0x327f66['stdout'] : '',
      ]
        [_0x10861d(0x111)](Boolean)
        [_0x10861d(0x140)](_0x333eca[_0x10861d(0x17b)]);
      if (
        (_0x327f66[_0x10861d(0x163)] ||
          _0x333eca[_0x10861d(0x175)](shouldRetryHelper, _0x39c399)) &&
        _0x333eca['xBYcf'](_0x462f91, _0x236db2)
      ) {
        await delay((0x388 + 0x2 * -0xc6d + 0x1746) * _0x462f91);
        continue;
      }
      throw new Error(_0x39c399);
    }
    throw new Error(
      _0x10861d(0x190) + 'IPC\x20helper' + _0x10861d(0x195) + 'empts\x20exha' + 'usted.'
    );
  },
  shouldLogIpc = () => {
    const _0x350f26 = _0xe422e,
      _0x87b25c = {
        vZzOE: function (_0x485c49, _0x29d177) {
          return _0x485c49 === _0x29d177;
        },
        jVnoI: function (_0x276366, _0x5a2cb5) {
          return _0x276366 === _0x5a2cb5;
        },
        IFQva: 'yes',
      },
      _0x2f3176 = ('' + (process['env']['AGLIT_SDK_' + _0x350f26(0xf3) + _0x350f26(0x12b)] ?? ''))
        ['trim']()
        ['toLowerCas' + 'e']();
    return (
      _0x2f3176 === '1' ||
      _0x87b25c['vZzOE'](_0x2f3176, _0x350f26(0x161)) ||
      _0x87b25c['jVnoI'](_0x2f3176, _0x87b25c['IFQva'])
    );
  },
  allowSocketFallback = () => {
    const _0x59e03d = _0xe422e,
      _0x502b28 = { FXTHH: _0x59e03d(0x10d) },
      _0x359cb8 = ('' + (process['env']['AGLIT_SDK_' + 'ALLOW_SOCK' + 'ET_FALLBAC' + 'K'] ?? ''))
        ['trim']()
        ['toLowerCas' + 'e']();
    return _0x359cb8 === '1' || _0x359cb8 === 'true' || _0x359cb8 === _0x502b28['FXTHH'];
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
    0x1 * 0x25f2 + 0xc75 + 0x3 * -0x109b,
    -0xb2d * -0x1 + 0x1d5d + -0x272c,
    -0x1997 * 0x1 + -0x1953 + -0x1 * -0x35a6,
  ],
  shouldRetrySocket = _0x533185 =>
    SOCKET_RETRYABLE_PATTERNS[_0xe422e(0x145)](_0x3b0e21 => _0x3b0e21['test'](_0x533185)),
  isSocketPermissionError = _0x25f5fa => {
    const _0x5440f9 = _0xe422e,
      _0x492e3e = {
        TCeXa: function (_0x48da93, _0x39ed1c) {
          return _0x48da93 in _0x39ed1c;
        },
        CSRmO: 'message',
        KxhRh: function (_0x58dad7, _0x4e2de3) {
          return _0x58dad7(_0x4e2de3);
        },
        plLKP: _0x5440f9(0x138),
        WOlyj: function (_0x4fec4c, _0x46a44d) {
          return _0x4fec4c === _0x46a44d;
        },
        DgeNf: _0x5440f9(0xf4),
        CQBub: _0x5440f9(0x1ab),
      },
      _0x12763c =
        _0x25f5fa instanceof Error
          ? _0x25f5fa[_0x5440f9(0x189)]
          : _0x25f5fa &&
              typeof _0x25f5fa == _0x5440f9(0x138) &&
              _0x492e3e[_0x5440f9(0x1b3)](_0x492e3e['CSRmO'], _0x25f5fa)
            ? String(_0x25f5fa['message'])
            : _0x492e3e[_0x5440f9(0x121)](String, _0x25f5fa ?? ''),
      _0x489482 =
        _0x25f5fa && typeof _0x25f5fa == _0x492e3e['plLKP'] && _0x5440f9(0x12f) in _0x25f5fa
          ? _0x492e3e[_0x5440f9(0x121)](String, _0x25f5fa[_0x5440f9(0x12f)] || '')
          : '';
    return (
      _0x492e3e[_0x5440f9(0x131)](_0x489482, _0x492e3e[_0x5440f9(0x180)]) ||
      _0x489482 === _0x492e3e['CQBub'] ||
      /operation not permitted/i['test'](_0x12763c) ||
      /permission denied/i['test'](_0x12763c)
    );
  },
  isHelperMissingError = _0x19ec35 => {
    const _0x22e3e8 = _0xe422e,
      _0x386713 = { wcaPp: _0x22e3e8(0x18f) + '\x20available', KQmcc: 'ENOENT' };
    if (!_0x19ec35 || typeof _0x19ec35 != _0x22e3e8(0x138)) return !(-0x1ef5 + -0x21a + 0x2110);
    const _0x47c8b9 = _0x19ec35['message'] || '',
      _0x512dcd = _0x19ec35['code'] || '';
    return (
      _0x47c8b9['includes'](_0x386713['wcaPp']) ||
      _0x47c8b9['includes'](_0x22e3e8(0xf1)) ||
      _0x512dcd === _0x386713['KQmcc']
    );
  },
  createIpcFetch = _0x110f85 => async (_0x392598, _0x6194f0) => {
    const _0x1e78ea = _0xe422e,
      _0x2e2c0d = { XGlPd: _0x1e78ea(0x144) },
      _0x1fa941 =
        typeof _0x392598 == 'string' ? new URL(_0x392598) : new URL(_0x392598['toString']()),
      _0x3e5b5e = (_0x6194f0?.['method'] ?? _0x2e2c0d['XGlPd'])[_0x1e78ea(0x16d) + 'e'](),
      _0x5276e8 = normalizeHeaders(_0x6194f0?.[_0x1e78ea(0x1a8)]),
      _0x3e36f7 = await parseRequestBody(
        _0x6194f0?.[_0x1e78ea(0x19e)] ?? void (0x1d48 + -0x196e + 0x1 * -0x3da),
        _0x5276e8
      ),
      _0x107045 = await callLocalSdkIpc(
        {
          method: _0x3e5b5e,
          path: '' + _0x1fa941[_0x1e78ea(0x16e)] + _0x1fa941['search'],
          body: _0x3e36f7,
          headers: _0x5276e8,
        },
        _0x110f85
      );
    return buildResponse(_0x107045, 0x8eb * -0x1 + 0x24c1 + -0x1b0e);
  };
exports[_0xe422e(0x132) + _0xe422e(0x12c)] = createIpcFetch;
class PersistentIpcConnection {
  constructor(_0x392519) {
    const _0x20c0af = _0xe422e,
      _0x1022d5 = {
        GoUoX: function (_0x36026e, _0x5c432e) {
          return _0x36026e(_0x5c432e);
        },
      };
    ((this[_0x20c0af(0x147)] = _0x392519),
      (this[_0x20c0af(0x1ac)] = null),
      (this['pendingRes' + _0x20c0af(0x185)] = new Map()),
      (this['buffer'] = ''),
      (this[_0x20c0af(0x177) + 'se'] = null),
      (this['handshakeT' + 'imer'] = null),
      (this['config'] = _0x1022d5['GoUoX'](loadConfig, _0x392519)));
  }
  [_0xe422e(0x15b) + 'ig']() {
    const _0x3bfea7 = _0xe422e,
      _0xd0d26d = {
        tjopd: function (_0x5a32f5, _0x269bc7) {
          return _0x5a32f5 !== _0x269bc7;
        },
      },
      _0x86a541 = loadConfig(this[_0x3bfea7(0x147)]);
    (!this['config'] ||
      _0x86a541[_0x3bfea7(0x119)] !== this[_0x3bfea7(0x181)][_0x3bfea7(0x119)] ||
      _0xd0d26d[_0x3bfea7(0x142)](_0x86a541[_0x3bfea7(0x112)], this['config'][_0x3bfea7(0x112)])) &&
      ((this[_0x3bfea7(0x181)] = _0x86a541), this[_0x3bfea7(0x18c)]());
  }
  ['restart']() {
    const _0x2228d2 = _0xe422e;
    (this[_0x2228d2(0x1ac)] && (this[_0x2228d2(0x1ac)]['destroy'](), (this['socket'] = null)),
      this['readyRejec' + 't'] &&
        this[_0x2228d2(0x14c) + 't'](
          new Error('Local\x20SDK\x20' + 'IPC\x20connec' + _0x2228d2(0x13d))
        ),
      this['handshakeT' + 'imer'] &&
        (clearTimeout(this['handshakeT' + _0x2228d2(0x122)]),
        (this[_0x2228d2(0x1b2) + _0x2228d2(0x122)] = null)),
      (this['readyPromi' + 'se'] = null),
      (this['readyResol' + 've'] = void (0x145 * -0xe + 0x38b + 0xe3b)),
      (this[_0x2228d2(0x14c) + 't'] = void (-0x1c97 + -0xc5 + 0x1 * 0x1d5c)));
  }
  [_0xe422e(0xf5) + _0xe422e(0x146)]() {
    const _0x380582 = _0xe422e;
    if (this['readyPromi' + 'se']) return this[_0x380582(0x177) + 'se'];
    if ((this['ensureConf' + 'ig'](), !this['socket'])) {
      if (!this[_0x380582(0x181)]['endpoint'])
        throw new Error('Local\x20SDK\x20' + 'IPC\x20endpoi' + _0x380582(0x1a5) + '.');
      ((this['socket'] = net_1[_0x380582(0x191)]['createConn' + _0x380582(0x1a1)](
        this['config']['endpoint']
      )),
        this[_0x380582(0x1ac)]['setEncodin' + 'g'](_0x380582(0x15d)),
        this[_0x380582(0x1ac)]['on'](_0x380582(0xfa), () => this['sendHandsh' + 'ake']()),
        this['socket']['on'](_0x380582(0x192), _0x1b7b42 => this[_0x380582(0x1ae)](_0x1b7b42)),
        this[_0x380582(0x1ac)]['on']('error', _0x4ad17b => this[_0x380582(0x1b8) + 'r'](_0x4ad17b)),
        this['socket']['on'](_0x380582(0x182), () => this[_0x380582(0x102) + 'e']()));
    }
    return (
      (this[_0x380582(0x177) + 'se'] = new Promise((_0x42c98d, _0x55a86a) => {
        const _0x31aad4 = _0x380582;
        ((this['readyResol' + 've'] = _0x42c98d), (this[_0x31aad4(0x14c) + 't'] = _0x55a86a));
      })),
      (this['handshakeT' + _0x380582(0x122)] = setTimeout(() => {
        const _0x4f7795 = _0x380582,
          _0x5cfa34 = new Error(
            'Local\x20SDK\x20' +
              'IPC\x20handsh' +
              _0x4f7795(0xf8) +
              _0x4f7795(0x150) +
              HANDSHAKE_TIMEOUT_MS +
              'ms'
          );
        (this[_0x4f7795(0x103)](_0x5cfa34), this['readyRejec' + 't']?.(_0x5cfa34));
      }, HANDSHAKE_TIMEOUT_MS)),
      this['readyPromi' + 'se']
    );
  }
  ['sendHandsh' + _0xe422e(0x184)]() {
    const _0x3ea62d = _0xe422e;
    if (this['socket']) {
      if (!this['config'][_0x3ea62d(0x112)]) {
        this['handleErro' + 'r'](
          new Error('Local\x20SDK\x20' + 'IPC\x20token\x20' + _0x3ea62d(0x13e))
        );
        return;
      }
      this[_0x3ea62d(0x1ac)]['write'](
        JSON['stringify']({ type: HANDSHAKE_TYPE, token: this['config']['token'] }) + '\x0a'
      );
    }
  }
  [_0xe422e(0x1ae)](_0x354cf8) {
    const _0x481a54 = _0xe422e,
      _0x179b72 = {
        bjAeE: function (_0x1c8d24, _0xa4fbc) {
          return _0x1c8d24 == _0xa4fbc;
        },
        CaKjz: function (_0x4be1c0, _0x323fa0) {
          return _0x4be1c0(_0x323fa0);
        },
        gKJdp: 'Local\x20SDK\x20' + 'IPC\x20error',
      },
      _0x54a682 = typeof _0x354cf8 == 'string' ? _0x354cf8 : _0x354cf8['toString']('utf8');
    this[_0x481a54(0x110)] += _0x54a682;
    const _0x4946ec = this[_0x481a54(0x110)][_0x481a54(0x14f)]('\x0a');
    this['buffer'] = _0x4946ec['pop']() ?? '';
    for (const _0x3f52f7 of _0x4946ec) {
      if (!_0x3f52f7[_0x481a54(0x104)]()) continue;
      let _0x1f6879;
      try {
        _0x1f6879 = JSON[_0x481a54(0x125)](_0x3f52f7);
      } catch (_0xb50154) {
        this['handleErro' + 'r'](_0xb50154);
        continue;
      }
      if (_0x1f6879[_0x481a54(0x1a7)] === HANDSHAKE_TYPE) {
        _0x1f6879['ok'] === !(0x179f * 0x1 + -0x1987 * -0x1 + -0x2 * 0x1893)
          ? (this[_0x481a54(0x1b2) + _0x481a54(0x122)] &&
              (clearTimeout(this[_0x481a54(0x1b2) + _0x481a54(0x122)]),
              (this['handshakeT' + _0x481a54(0x122)] = null)),
            this[_0x481a54(0x18b) + 've']?.())
          : (this[_0x481a54(0x1b2) + 'imer'] &&
              (clearTimeout(this[_0x481a54(0x1b2) + _0x481a54(0x122)]),
              (this[_0x481a54(0x1b2) + 'imer'] = null)),
            this[_0x481a54(0x14c) + 't']?.(
              new Error(
                _0x1f6879[_0x481a54(0xf9)] ||
                  _0x481a54(0x190) + _0x481a54(0x12d) + 'ake\x20reject' + 'ed'
              )
            ),
            this[_0x481a54(0x18c)]());
        continue;
      }
      const _0x58e8b3 = _0x179b72[_0x481a54(0x172)](typeof _0x1f6879['id'], _0x481a54(0x167))
        ? _0x1f6879['id']
        : String(_0x1f6879['id'] ?? '');
      if (!_0x58e8b3) continue;
      const _0x422617 = this['pendingRes' + _0x481a54(0x185)]['get'](_0x58e8b3);
      if (_0x422617) {
        if (
          (_0x179b72['CaKjz'](clearTimeout, _0x422617[_0x481a54(0x13f)]),
          this['pendingRes' + 'ponses'][_0x481a54(0x136)](_0x58e8b3),
          _0x1f6879['ok'] === !(0x161 * 0x9 + 0x6d * 0x3b + -0xd * 0x2e3))
        ) {
          _0x422617['reject'](new Error(_0x1f6879[_0x481a54(0xf9)] || _0x179b72[_0x481a54(0x105)]));
          continue;
        }
        _0x422617[_0x481a54(0x10b)](_0x1f6879[_0x481a54(0x130)]);
      }
    }
  }
  ['handleErro' + 'r'](_0x5eb2da) {
    this['cleanup'](_0x5eb2da);
  }
  [_0xe422e(0x102) + 'e']() {
    const _0x2a8ec3 = _0xe422e;
    this[_0x2a8ec3(0x103)](
      new Error('Local\x20SDK\x20' + _0x2a8ec3(0x11a) + 'tion\x20close' + 'd')
    );
  }
  ['cleanup'](_0x3bf3b9) {
    const _0x2d4a55 = _0xe422e;
    (this['socket'] && (this[_0x2d4a55(0x1ac)]['destroy'](), (this[_0x2d4a55(0x1ac)] = null)),
      this['handshakeT' + _0x2d4a55(0x122)] &&
        (clearTimeout(this['handshakeT' + 'imer']), (this[_0x2d4a55(0x1b2) + 'imer'] = null)),
      (this['readyPromi' + 'se'] = null),
      (this['readyResol' + 've'] = void (-0xa9 * -0x15 + 0x1ea5 + 0x279 * -0x12)),
      (this['readyRejec' + 't'] = void (-0x1 * 0xb82 + 0x1051 + -0x4cf)));
    for (const _0x51aa43 of this[_0x2d4a55(0x17d) + 'ponses']['values']())
      (clearTimeout(_0x51aa43['timer']), _0x51aa43['reject'](_0x3bf3b9));
    this['pendingRes' + _0x2d4a55(0x185)][_0x2d4a55(0x17e)]();
  }
  ['close']() {
    const _0x44249a = _0xe422e;
    this[_0x44249a(0x103)](
      new Error('Local\x20SDK\x20' + _0x44249a(0x11a) + 'tion\x20close' + 'd\x20by\x20clien' + 't')
    );
  }
  async ['send'](_0x50735a, _0xcd1a32) {
    const _0x1cf392 = _0xe422e;
    if ((await this['ensureConn' + 'ected'](), !this[_0x1cf392(0x1ac)]))
      throw new Error(
        'Local\x20SDK\x20' + 'IPC\x20connec' + 'tion\x20is\x20no' + 't\x20availabl' + 'e'
      );
    return new Promise((_0x5846d3, _0x574dfb) => {
      const _0x1cdda6 = _0x1cf392,
        _0x38e4ed = _0x50735a['id'],
        _0x45c3f1 = setTimeout(() => {
          const _0xc7baaf = _0x4a01;
          this[_0xc7baaf(0x17d) + _0xc7baaf(0x185)][_0xc7baaf(0x136)](_0x38e4ed);
          const _0x3c8044 = new Error(
            _0xc7baaf(0x190) + 'IPC\x20timeou' + _0xc7baaf(0x150) + _0xcd1a32 + 'ms'
          );
          (this['cleanup'](_0x3c8044), _0x574dfb(_0x3c8044));
        }, _0xcd1a32);
      (this['pendingRes' + 'ponses']['set'](_0x38e4ed, {
        resolve: _0x5846d3,
        reject: _0x574dfb,
        timer: _0x45c3f1,
      }),
        this[_0x1cdda6(0x1ac)]['write'](JSON['stringify'](_0x50735a) + '\x0a'));
    });
  }
}
const connectionPool = new Map(),
  closeLocalSdkIpcConnections = () => {
    const _0xcd1023 = _0xe422e;
    for (const _0x547b08 of connectionPool['values']()) _0x547b08[_0xcd1023(0x182)]();
    connectionPool[_0xcd1023(0x17e)]();
    for (const _0x1b8f5b of persistentHelpers['values']()) _0x1b8f5b['destroy']();
    persistentHelpers['clear']();
  };
function _0x510f() {
  const _0x404d0b = [
    'zw5ZDxjLq29UBG',
    'C2vUza',
    'C3rKB3v0',
    'ywTLihrPBwvVDq',
    'zxjYB3i',
    'y29UBMvJDa',
    'svjoy3m',
    'y29Uy2f0',
    'u2rRsxbJq29UBG',
    'BenSAwvUDa',
    'q3zVtLO',
    'mte1mtC2suXZsgrT',
    'ChvZAa',
    'AgfUzgXLq2XVCW',
    'y2XLyw51Ca',
    'DhjPBq',
    'z0Tkzha',
    'zxnRDg9WigfWCa',
    'quDmsvrFu0rlxW',
    'zgvMAw5LuhjVCa',
    'C3rKzxjY',
    'zNjVBq',
    'CMvZB2X2zq',
    'uunbs2i',
    'EwvZ',
    'BMv0',
    'z2v0',
    'yNvMzMvY',
    'zMLSDgvY',
    'Dg9Rzw4',
    'ywjSzq',
    'ls1WzxjZAxn0zq',
    'BvbVrxu',
    'AxrLzcb3AxrOia',
    'Aw52ywXPzcbYzq',
    'Ag9TzwrPCG',
    'zw5KCg9PBNq',
    'svbdignVBM5LyW',
    'y2HPBgq',
    'x19LC01VzhvSzq',
    'zfjyuhu',
    'DwvZDhm',
    'Cg9W',
    'EhbJ',
    's3HOuMG',
    'Aw1LCG',
    'C2rRlwLWyY5QCW',
    'Agv4',
    'CgfYC2u',
    'C3bHD24',
    'mtiWtLLAwfPo',
    'mty1ndeZnhLgy2DqEq',
    'zvrktLq',
    'lIbjCYb0AguGza',
    'uvvfu1rt',
    'zxrJAa',
    'svbdigHHBMrZAa',
    'BIbtDxbWB3j0',
    'y29Kzq',
    'CMvZDwX0',
    'v09SEwO',
    'y3jLyxrLsxbJrG',
    'CMfUzg9Tvvvjra',
    'Cgf0Aa',
    'CMvXDwvZDa',
    'zgvSzxrL',
    'nZi2mdn1wfHluuy',
    'B2jQzwn0',
    'zgvZDhjVEq',
    'CgLWzq',
    'BKXRBhC',
    'Dg9Wq2XPzw50',
    'DgLVBIbYzxnLDa',
    'BwLZC2LUzY4',
    'DgLTzxi',
    'AM9PBG',
    'zgfYD2LU',
    'DgPVCgq',
    'qujrtvq',
    'r0vu',
    'C29Tzq',
    'zwn0zwq',
    'y29UzMLNugf0Aa',
    'zw52',
    'C3rKAw4',
    'y29Kzsa',
    'Bwf4u3rHCNrbDa',
    'CMvHzhLszwPLyW',
    'AgvSCgvYugf0Aa',
    'qM93sNy',
    'C3bSAxq',
    'DcbHzNrLCIa',
    'y2XVC2vmB2nHBa',
    'ugvYC2LZDgvUDa',
    'uM9HBwLUzW',
    'C3bKqxK',
    'u0Lhs0Lmta',
    'zxnZ',
    'zNvUy3rPB24',
    'CMvHzhK',
    'Ahr0CdOVl2XVyW',
    'mte1odzLug9WtgS',
    'zw5ZDxjLq29UzG',
    'mtiXmfbuEK9TBa',
    'DxrMoa',
    'igLUAxrPywXPEG',
    'A2LSBa',
    'y3jLyxrLtg9Jyq',
    'Dhj1zq',
    'ig9YihrVA2vUlG',
    'CMv0CNLHyMXL',
    'CgvZ',
    'EhbJrw5KCg9PBG',
    'C2v0',
    'C3rYAw5N',
    'wfb0z24',
    'mJa2A1Hwv1jl',
    'BwvVDxqGywz0zq',
    'C2XPy2u',
    'y3jLyxrLrgvZAW',
    'Dg9vChbLCKnHCW',
    'Cgf0Ag5HBwu',
    'Bwv0Ag9K',
    'igHLBhbLCIbLCG',
    'z1bHDgG',
    'yMPbzuu',
    'DgvTChrZ',
    'BI9QC29U',
    'zefRA1O',
    'CK5fwLO',
    'CMvHzhLqCM9TAq',
    'igv4AxrLzcb3Aq',
    'nZy2mtu1DMTzsfzO',
    'mtjuue9RB1q',
    'v3bMz0q',
    'rfvvBMi',
    'CgvUzgLUz1jLCW',
    'y2XLyxi',
    'rxL5ruS',
    'rgDLtMy',
    'y29UzMLN',
    'y2XVC2u',
    'ihWG',
    'ywTL',
    'Cg9UC2vZ',
    'x19PBxbVCNrezq',
    'tMfTzq',
    'yxr0zw1WDhmGzq',
    'BwvZC2fNzq',
    'qLLqqvntx1HqqW',
    'CMvHzhLszxnVBa',
    'CMvZDgfYDa',
    'mJHis3rNCxK',
    'EgHHDxn0zwqU',
    'AgvSCgvYig5VDa',
    'tg9JywWGu0rlia',
    'zgvMyxvSDa',
    'zgf0yq',
    'x1bbveG',
    'Dg9tDhjPBMC',
    'ihjLDhj5igf0Da',
    'CMvQzwn0',
    'CgXHDgzVCM0',
    'Dg9mB3DLCKnHCW',
    'mZiXodCYmgvUCKfRtW',
    'ywXtzgTdB25MAq',
    'mtm2oti0mfnHBvrquq',
    'igLZig1PC3nPBG',
    'BLHgv3i',
    'yM9KEq',
    'sgvSCgvYigrLCW',
    'D2LUmZi',
    'zwn0Aw9U',
    'y2XPzw50',
    'zwn0Aw9UCW',
    'CMvKDwnL',
    'BNqGBwLZC2LUzW',
    's0Hivei',
    'DhLWzq',
    'AgvHzgvYCW',
    'ihj1BM5PBMC/',
    'vu1qsMG',
    'rufdq0vt',
    'C29JA2v0',
    'CMvZB2X2zuXVyW',
    'AgfUzgXLrgf0yq',
    'uefuq0G',
    'lMnVBMzPzW',
    'D3jPDgu',
    'AgfUzhnOywTLva',
    'venLwge',
    'yxbWBgLJyxrPBW',
    'twnHELC',
    'C2XIBKK',
    'qNHPzNm',
    'AgfUzgXLrxjYBW',
    'x0rbvefFuefusa',
    'CgvUzgLUz1jLCq',
    'A2Hgq2e',
    'DgvZDa',
    'x0HftfbfuG',
    'svbdigHLBhbLCG',
    'ig5VDcbHDMfPBa',
    'DgvK',
    'ru5pru5u',
    'AgfZ',
    'te9hx0Lqq19srq',
    'rvbfuK0',
  ];
  _0x510f = function () {
    return _0x404d0b;
  };
  return _0x510f();
}
exports[_0xe422e(0x151) + _0xe422e(0xfd) + _0xe422e(0x1a3)] = closeLocalSdkIpcConnections;
const getConnection = _0x216ff3 => (
    connectionPool[_0xe422e(0xf2)](_0x216ff3) ||
      connectionPool['set'](_0x216ff3, new PersistentIpcConnection(_0x216ff3)),
    connectionPool['get'](_0x216ff3)
  ),
  resetConnection = _0xe16e3d => {
    const _0x3a4ac9 = _0xe422e,
      _0x1cfda1 = connectionPool['get'](_0xe16e3d);
    _0x1cfda1 && (_0x1cfda1['close'](), connectionPool[_0x3a4ac9(0x136)](_0xe16e3d));
  };
async function callLocalSdkIpc(_0x32172a, _0x3f048b) {
  const _0x1bfb09 = _0xe422e,
    _0x245a1c = {
      aoOBP: function (_0x1580f8, _0x15c5bb) {
        return _0x1580f8(_0x15c5bb);
      },
      UMPJh: function (_0x461c8f) {
        return _0x461c8f();
      },
      gLgEJ: function (_0x4351c2, _0x3acfa4) {
        return _0x4351c2 === _0x3acfa4;
      },
      Wsubr: function (_0x35f1f1) {
        return _0x35f1f1();
      },
      gpKnQ: function (_0x1f1443, _0x5ee708) {
        return _0x1f1443 <= _0x5ee708;
      },
      QCAKb: function (_0x53b595, _0x587a85) {
        return _0x53b595(_0x587a85);
      },
      BowJv: function (_0x7515a9, _0x2009bd) {
        return _0x7515a9 instanceof _0x2009bd;
      },
      tuKlO: function (_0x429c69, _0x2509af) {
        return _0x429c69(_0x2509af);
      },
      HwYVv: function (_0x5e5673, _0x3c0fcd) {
        return _0x5e5673 - _0x3c0fcd;
      },
      XPtgn: 'Local\x20SDK\x20' + 'IPC\x20retry\x20' + _0x1bfb09(0x188) + _0x1bfb09(0x18e),
    };
  shouldLogIpc() &&
    console['error']('[sdk-ipc]\x20' + _0x1bfb09(0x135), {
      method: _0x32172a[_0x1bfb09(0x16f)],
      path: _0x32172a[_0x1bfb09(0x134)],
    });
  const _0x3b2b2f = resolveConfigPath(_0x3f048b?.['configPath']),
    _0x966394 = _0x3f048b?.['timeoutMs'] ?? DEFAULT_TIMEOUT_MS,
    _0x5dbb8b = _0x245a1c['aoOBP'](loadConfig, _0x3b2b2f),
    _0x22dfd7 = resolveHelperPath(_0x5dbb8b),
    _0x2f2045 = !!(_0x22dfd7 && fs_1[_0x1bfb09(0x191)]['existsSync'](_0x22dfd7));
  if (
    isMacOs &&
    !_0x245a1c['UMPJh'](shouldBypassHelper) &&
    (_0x245a1c['gLgEJ'](_0x5dbb8b['transport'], _0x1bfb09(0x120)) ||
      (_0x245a1c[_0x1bfb09(0x1aa)](shouldForceHelper) && _0x2f2045))
  )
    try {
      return await callViaHelper(_0x32172a, _0x3b2b2f, _0x966394);
    } catch (_0x3d020a) {
      if (!_0x245a1c['Wsubr'](allowSocketFallback) || !isHelperMissingError(_0x3d020a))
        throw _0x3d020a;
    }
  const _0x2fca83 = {
      id:
        typeof crypto_1[_0x1bfb09(0x191)]['randomUUID'] == _0x1bfb09(0x157)
          ? crypto_1['default'][_0x1bfb09(0x133)]()
          : crypto_1['default']
              ['randomByte' + 's'](-0x5c9 * -0x1 + 0x1524 + -0x1add)
              [_0x1bfb09(0x194)](_0x1bfb09(0x124)),
      request: _0x32172a,
    },
    _0xf23591 = SOCKET_RETRY_DELAYS_MS['length'] + (0x58d + 0x1a * 0x26 + -0x968);
  for (
    let _0x27a0fd = -0xb01 + 0x1ac7 + 0xfc5 * -0x1;
    _0x245a1c['gpKnQ'](_0x27a0fd, _0xf23591);
    _0x27a0fd += -0x1 * 0x2479 + 0x1c9f * -0x1 + 0x4119
  ) {
    const _0x30815c = _0x245a1c[_0x1bfb09(0x10c)](getConnection, _0x3b2b2f);
    try {
      return await _0x30815c['send'](_0x2fca83, _0x966394);
    } catch (_0x13b4fd) {
      if (isMacOs && _0x2f2045 && isSocketPermissionError(_0x13b4fd) && !shouldBypassHelper())
        return await callViaHelper(_0x32172a, _0x3b2b2f, _0x966394);
      const _0x51606a = _0x245a1c[_0x1bfb09(0x14e)](_0x13b4fd, Error)
        ? _0x13b4fd[_0x1bfb09(0x189)]
        : String(_0x13b4fd);
      if (!(_0x245a1c['tuKlO'](shouldRetrySocket, _0x51606a) && _0x27a0fd < _0xf23591))
        throw _0x13b4fd;
      (_0x245a1c['tuKlO'](resetConnection, _0x3b2b2f),
        await delay(
          SOCKET_RETRY_DELAYS_MS[_0x245a1c['HwYVv'](_0x27a0fd, -0x1 * 0x2485 + 0xac4 + 0x19c2)] ??
            SOCKET_RETRY_DELAYS_MS['at'](-(-0x1 * 0x19 + 0x13e1 * -0x1 + -0xf * -0x155)) ??
            -0x2 * 0xfd6 + 0x18b5 + -0x1 * -0x823
        ));
    }
  }
  throw new Error(_0x245a1c[_0x1bfb09(0x168)]);
}
function createLocalClient(_0x2b8ad5) {
  const _0x834eaa = _0xe422e,
    _0x744efc = (0x140b + -0x2680 * -0x1 + -0x3a8b, exports['createIpcF' + 'etch'])(_0x2b8ad5),
    _0x157962 = (-0x2a * 0x28 + 0x5 * 0x21a + -0x3f2,
    desktop_client_1[_0x834eaa(0x16c) + _0x834eaa(0x13c)])({
      baseUrl: _0x834eaa(0x159) + 'alhost',
      fetch: _0x744efc,
    });
  return {
    GET: (_0x5351c7, _0x313402) => _0x157962[_0x834eaa(0x144)](_0x5351c7, _0x313402),
    POST: (_0x322b64, _0x2f0d26) => _0x157962['POST'](_0x322b64, _0x2f0d26),
    PUT: (_0xc0cff6, _0x385dec) => _0x157962['PUT'](_0xc0cff6, _0x385dec),
    PATCH: (_0x4fb9fe, _0x376c64) => _0x157962[_0x834eaa(0x1af)](_0x4fb9fe, _0x376c64),
    DELETE: (_0x2d0f9e, _0x2fbdcd) => _0x157962['DELETE'](_0x2d0f9e, _0x2fbdcd),
  };
}
exports[_0xe422e(0x1ad) + _0xe422e(0x19a) + _0xe422e(0x171)] = resolveConfigPath;
