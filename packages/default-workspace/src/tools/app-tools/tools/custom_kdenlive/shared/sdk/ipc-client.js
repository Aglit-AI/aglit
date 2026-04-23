'use strict';
const _0x245481 = _0x2c09;
(function (_0x3a003b, _0x39fa28) {
  const _0x5e3703 = _0x2c09,
    _0x39f5b4 = _0x3a003b();
  while (!![]) {
    try {
      const _0x1d1f7c =
        (-parseInt(_0x5e3703(0x241)) / (0x29 * -0x9 + 0x2206 + -0x2 * 0x104a)) *
          (parseInt(_0x5e3703(0x261)) / (0xc29 + -0x1 * 0x19c3 + -0x10c * -0xd)) +
        -parseInt(_0x5e3703(0x2a1)) / (-0x1 * 0x17b3 + -0x1dff + 0x3 * 0x11e7) +
        parseInt(_0x5e3703(0x224)) / (0x2b3 * -0x1 + -0x61f * -0x1 + -0x368) +
        -parseInt(_0x5e3703(0x276)) / (-0x2 * 0x4f8 + 0x5ea + -0x17 * -0x2d) +
        (parseInt(_0x5e3703(0x266)) / (-0x3 * 0xa3d + -0x23e6 * -0x1 + -0x529)) *
          (parseInt(_0x5e3703(0x264)) / (-0x2bb + -0x1511 + 0x17d3)) +
        -parseInt(_0x5e3703(0x23c)) / (-0x1def + 0xb77 * 0x2 + 0x709) +
        parseInt(_0x5e3703(0x25a)) / (-0x466 + 0x2352 + -0x1ee3 * 0x1);
      if (_0x1d1f7c === _0x39fa28) break;
      else _0x39f5b4['push'](_0x39f5b4['shift']());
    } catch (_0x103af5) {
      _0x39f5b4['push'](_0x39f5b4['shift']());
    }
  }
})(_0x3afc, 0x1e0a3 + 0x15a0f * -0x5 + 0xac2d2);
var __importDefault =
  (this && this['__importDe' + 'fault']) ||
  function (_0xc31b87) {
    return _0xc31b87 && _0xc31b87['__esModule'] ? _0xc31b87 : { default: _0xc31b87 };
  };
(Object[_0x245481(0x25e) + 'erty'](exports, _0x245481(0x210), {
  value: !(-0x37d * 0x1 + -0x7a * 0x4f + 0x1 * 0x2923),
}),
  (exports[_0x245481(0x2be) + 'alSdkConfi' + 'gPath'] =
    exports['closeLocal' + _0x245481(0x290) + 'ections'] =
    exports['createIpcF' + 'etch'] =
      void (-0x3cd * -0x4 + 0x21ed + -0x3121)),
  (exports[_0x245481(0x218) + 'dkIpc'] = callLocalSdkIpc),
  (exports['createLoca' + _0x245481(0x275)] = createLocalClient));
const crypto_1 = __importDefault(require('crypto')),
  fs_1 = __importDefault(require('fs')),
  net_1 = __importDefault(require(_0x245481(0x279))),
  os_1 = __importDefault(require('os')),
  path_1 = __importDefault(require(_0x245481(0x292))),
  child_process_1 = require('child_proc' + 'ess'),
  desktop_client_1 = require('./desktop-' + 'client'),
  withWindowsHide = _0x472290 =>
    process['platform'] !== 'win32' || typeof _0x472290['windowsHid' + 'e'] == 'boolean'
      ? _0x472290
      : { ..._0x472290, windowsHide: !(0x5 * -0x8b + -0x1dee + -0x1 * -0x20a5) },
  DEFAULT_TIMEOUT_MS = -0xd72c401b + 0x1a4d * -0x66741 + 0x1ff95e8a7,
  HANDSHAKE_TYPE = 'handshake',
  HANDSHAKE_TIMEOUT_MS = -0x591 * 0x3 + -0x1cf * -0x6 + 0x2519,
  resolveUserDataPath = () => {
    const _0x49ecc0 = _0x245481,
      _0x50f8b9 = {
        wqwnb: function (_0x3a6042, _0x2150a3) {
          return _0x3a6042 === _0x2150a3;
        },
      },
      _0x1ca969 = process['env'][_0x49ecc0(0x226) + _0x49ecc0(0x1f4)];
    if (_0x1ca969)
      return _0x1ca969[_0x49ecc0(0x2a3)]('~/')
        ? path_1[_0x49ecc0(0x206)]['join'](
            os_1['default']['homedir'](),
            _0x1ca969[_0x49ecc0(0x20b)](-0x53a * 0x1 + -0x1 * -0x92f + 0x1 * -0x3f3)
          )
        : _0x1ca969[_0x49ecc0(0x2a3)]('~')
          ? path_1['default']['join'](
              os_1[_0x49ecc0(0x206)][_0x49ecc0(0x298)](),
              _0x1ca969['slice'](-0xff5 + 0x3 * -0x21e + 0x15 * 0x110)
            )
          : _0x1ca969;
    const _0x3e8ddd = _0x49ecc0(0x2bb);
    return process[_0x49ecc0(0x2bc)] === _0x49ecc0(0x24d)
      ? path_1['default']['join'](
          os_1[_0x49ecc0(0x206)][_0x49ecc0(0x298)](),
          _0x49ecc0(0x20f),
          _0x49ecc0(0x267) + _0x49ecc0(0x243),
          _0x3e8ddd
        )
      : _0x50f8b9['wqwnb'](process['platform'], 'win32')
        ? path_1['default']['join'](
            process[_0x49ecc0(0x22b)][_0x49ecc0(0x2b7)] ||
              path_1['default'][_0x49ecc0(0x273)](
                os_1[_0x49ecc0(0x206)]['homedir'](),
                _0x49ecc0(0x1f2),
                _0x49ecc0(0x2a7)
              ),
            _0x3e8ddd
          )
        : path_1['default']['join'](os_1[_0x49ecc0(0x206)]['homedir'](), '.config', _0x3e8ddd);
  },
  resolveConfigPath = _0x1e7420 => {
    const _0x56bcd6 = _0x245481,
      _0xcf9df0 = { ZoOCl: _0x56bcd6(0x272) + 'on' };
    if (_0x1e7420 && _0x1e7420[_0x56bcd6(0x22a)]())
      return path_1['default']['resolve'](_0x1e7420[_0x56bcd6(0x22a)]());
    const _0x45155c =
      process[_0x56bcd6(0x22b)][_0x56bcd6(0x2c2) + _0x56bcd6(0x21a)]?.['trim']() ||
      path_1[_0x56bcd6(0x206)]['join'](resolveUserDataPath(), _0x56bcd6(0x2b0));
    return path_1[_0x56bcd6(0x206)]['join'](_0x45155c, _0xcf9df0['ZoOCl']);
  },
  loadConfig = _0x20613f => {
    const _0x487bd8 = _0x245481,
      _0x264d64 = resolveConfigPath(_0x20613f);
    if (!fs_1[_0x487bd8(0x206)]['existsSync'](_0x264d64))
      throw new Error(
        'Local\x20SDK\x20' +
          _0x487bd8(0x205) +
          '\x20not\x20found' +
          _0x487bd8(0x209) +
          _0x264d64 +
          (_0x487bd8(0x1f5) + _0x487bd8(0x265) + '\x20running?')
      );
    const _0x152437 = fs_1[_0x487bd8(0x206)][_0x487bd8(0x235) + 'nc'](_0x264d64, 'utf8'),
      _0x4427ab = JSON[_0x487bd8(0x289)](_0x152437);
    if (
      !(
        _0x4427ab?.['transport'] === _0x487bd8(0x26c) ||
        !!(
          _0x4427ab?.[_0x487bd8(0x22c) + _0x487bd8(0x283)] ||
          _0x4427ab?.['xpcEndpoin' + _0x487bd8(0x20d)] ||
          _0x4427ab?.[_0x487bd8(0x23b)]
        )
      ) &&
      (!_0x4427ab?.['endpoint'] || !_0x4427ab?.[_0x487bd8(0x213)])
    )
      throw new Error(
        _0x487bd8(0x2ae) + 'IPC\x20config' + '\x20is\x20missin' + 'g\x20endpoint' + _0x487bd8(0x2a2)
      );
    return _0x4427ab;
  },
  buildResponse = (_0x2f8597, _0x1e9e01 = 0x1 * -0x1da + -0x1b1f + 0x1dc1) => {
    const _0x4dee28 = _0x245481,
      _0x409709 =
        _0x2f8597 === void (0x2 * -0x83f + 0x70b * -0x1 + 0x1789)
          ? ''
          : JSON[_0x4dee28(0x2a8)](_0x2f8597);
    return new Response(_0x409709, {
      status: _0x1e9e01,
      headers: { 'content-type': 'applicatio' + 'n/json' },
    });
  },
  normalizeHeaders = _0x196080 => {
    const _0x216854 = _0x245481;
    if (!_0x196080) return {};
    if (Array['isArray'](_0x196080))
      return _0x196080['reduce'](
        (_0x20874f, [_0x3821da, _0x543a6b]) => (
          (_0x20874f[_0x3821da[_0x216854(0x232) + 'e']()] = String(_0x543a6b)),
          _0x20874f
        ),
        {}
      );
    if (_0x196080 instanceof Headers) {
      const _0x5bd23d = {};
      return (
        _0x196080['forEach']((_0x604437, _0x594cac) => {
          const _0xfd8769 = _0x216854;
          _0x5bd23d[_0x594cac[_0xfd8769(0x232) + 'e']()] = _0x604437;
        }),
        _0x5bd23d
      );
    }
    return Object[_0x216854(0x202)](_0x196080)[_0x216854(0x246)](
      (_0x2988b5, _0x157483) => (
        (_0x2988b5[_0x157483['toLowerCas' + 'e']()] = String(_0x196080[_0x157483])),
        _0x2988b5
      ),
      {}
    );
  },
  parseRequestBody = async (_0x2d6966, _0x35043c) => {
    const _0x3c4d3b = _0x245481,
      _0x331b1d = {
        zTJwJ: function (_0x1592ce, _0x5a34f7) {
          return _0x1592ce != _0x5a34f7;
        },
        tIOUc: 'applicatio' + 'n/json',
      };
    if (_0x331b1d['zTJwJ'](_0x2d6966, null))
      return typeof _0x2d6966 == 'string'
        ? (_0x35043c[_0x3c4d3b(0x282) + 'pe'] ?? '')['includes'](_0x331b1d['tIOUc'])
          ? JSON['parse'](_0x2d6966)
          : _0x2d6966
        : _0x2d6966 instanceof Uint8Array
          ? Buffer['from'](_0x2d6966)[_0x3c4d3b(0x21d)](_0x3c4d3b(0x250))
          : _0x2d6966;
  },
  isMacOs = process[_0x245481(0x2bc)] === _0x245481(0x24d),
  shouldBypassHelper = () => {
    const _0x43edd7 = _0x245481,
      _0x45426b = ('' + (process[_0x43edd7(0x22b)]['AGLIT_SDK_' + _0x43edd7(0x248)] ?? ''))
        ['trim']()
        [_0x43edd7(0x232) + 'e']();
    return _0x45426b === '1' || _0x45426b === _0x43edd7(0x293) || _0x45426b === 'yes';
  },
  shouldForceHelper = () => {
    const _0x4008ef = _0x245481,
      _0x1f371e = {
        TINzr: function (_0x3864ac, _0x1287e6) {
          return _0x3864ac === _0x1287e6;
        },
        ZarLd: 'true',
      },
      _0x551c98 = ('' + (process[_0x4008ef(0x22b)]['AGLIT_SDK_' + 'FORCE_HELP' + 'ER'] ?? ''))
        [_0x4008ef(0x22a)]()
        ['toLowerCas' + 'e']();
    return (
      _0x1f371e[_0x4008ef(0x27a)](_0x551c98, '1') ||
      _0x551c98 === _0x1f371e['ZarLd'] ||
      _0x1f371e[_0x4008ef(0x27a)](_0x551c98, 'yes')
    );
  },
  resolveHelperPath = _0x17adf8 => {
    const _0x523864 = _0x245481,
      _0x4bb1b7 =
        process[_0x523864(0x22b)][_0x523864(0x2c2) + 'IPC_HELPER' + _0x523864(0x285)]?.[
          _0x523864(0x22a)
        ]();
    return (
      _0x4bb1b7 ||
      (_0x17adf8['helperPath'] && _0x17adf8[_0x523864(0x23b)]['trim']()
        ? _0x17adf8['helperPath']['trim']()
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
  shouldRetryHelper = _0x3f0796 =>
    HELPER_RETRYABLE_PATTERNS[_0x245481(0x1ef)](_0x3b5d61 =>
      _0x3b5d61[_0x245481(0x258)](_0x3f0796)
    ),
  HELPER_AUTH_FAILURE_PATTERNS = [/unauthorized/i, /invalid token/i, /handshake rejected/i],
  shouldRestartHelper = _0x112e3f =>
    HELPER_AUTH_FAILURE_PATTERNS[_0x245481(0x1ef)](_0x228e5d =>
      _0x228e5d[_0x245481(0x258)](_0x112e3f)
    ),
  delay = _0x24add4 => new Promise(_0x495ce8 => setTimeout(_0x495ce8, _0x24add4));
class PersistentHelper {
  constructor(_0x365a0b, _0x11b310) {
    const _0x556fb6 = _0x245481;
    ((this['child'] = null),
      (this[_0x556fb6(0x2c3) + 'uests'] = new Map()),
      (this[_0x556fb6(0x284)] = ''),
      (this[_0x556fb6(0x255) + 'se'] = null),
      (this[_0x556fb6(0x225) + 'tempts'] = 0x1863 + -0x59 * 0x9 + -0x103 * 0x15),
      (this[_0x556fb6(0x23b)] = _0x365a0b),
      (this['configPath'] = _0x11b310));
  }
  [_0x245481(0x21e) + _0x245481(0x277)]() {
    const _0x550b92 = _0x245481,
      _0x179161 = {
        UENhI: '--persiste' + 'nt',
        eDWnW: _0x550b92(0x212),
        PPAsc: 'error',
        EgsGh: _0x550b92(0x1fc),
      };
    return this['readyPromi' + 'se']
      ? this['readyPromi' + 'se']
      : ((this[_0x550b92(0x255) + 'se'] = new Promise((_0x126d4f, _0x3f4f5e) => {
          const _0x4f3a02 = _0x550b92;
          ((this[_0x4f3a02(0x254) + 've'] = _0x126d4f),
            (this['readyRejec' + 't'] = _0x3f4f5e),
            (this[_0x4f3a02(0x28f)] = (-0x1fc7 + -0x79 * -0x21 + 0x102e,
            child_process_1[_0x4f3a02(0x22f)])(
              this[_0x4f3a02(0x23b)],
              [_0x179161['UENhI']],
              withWindowsHide({ stdio: ['pipe', _0x4f3a02(0x212), _0x179161[_0x4f3a02(0x22e)]] })
            )),
            this['child']['stdout']?.[_0x4f3a02(0x29a) + 'g'](_0x4f3a02(0x27c)),
            this[_0x4f3a02(0x28f)]['stdout']?.['on']('data', _0x298d78 =>
              this['handleData'](_0x298d78)
            ),
            this['child']['stderr']?.['on'](_0x4f3a02(0x27b), () => {}),
            this['child']['on'](_0x179161[_0x4f3a02(0x26b)], _0xd0194c => {
              const _0x29b7fd = _0x4f3a02;
              this[_0x29b7fd(0x229) + 'r'](_0xd0194c);
            }),
            this[_0x4f3a02(0x28f)]['on'](_0x179161['EgsGh'], _0x31d11c => {
              const _0x44342c = _0x4f3a02;
              this[_0x44342c(0x253) + 'e'](_0x31d11c);
            }));
        })),
        this[_0x550b92(0x255) + 'se']);
  }
  [_0x245481(0x24b)](_0x513b30) {
    const _0x33daa6 = _0x245481,
      _0x1dead2 = {
        SpcYT: function (_0x5ba7f1, _0x36820e) {
          return _0x5ba7f1 === _0x36820e;
        },
        QMlHn: _0x33daa6(0x291) + '\x20helper\x20er' + _0x33daa6(0x23e),
      };
    this['buffer'] += _0x513b30;
    const _0x562646 = this['buffer'][_0x33daa6(0x2b3)]('\x0a');
    this['buffer'] = _0x562646[_0x33daa6(0x271)]() ?? '';
    for (const _0x1b61ce of _0x562646)
      if (_0x1b61ce['trim']())
        try {
          const _0x4daee1 = JSON[_0x33daa6(0x289)](_0x1b61ce);
          if (
            _0x1dead2[_0x33daa6(0x217)](
              _0x4daee1[_0x33daa6(0x2ac)],
              !(0x1 * 0x1ad + -0x126e + -0x1 * -0x10c1)
            )
          ) {
            this[_0x33daa6(0x254) + 've']?.();
            continue;
          }
          const _0x25119c = _0x4daee1['id'];
          if (!_0x25119c) continue;
          const _0x4b9ea1 = this[_0x33daa6(0x2c3) + _0x33daa6(0x1f9)]['get'](_0x25119c);
          if (!_0x4b9ea1) continue;
          (clearTimeout(_0x4b9ea1['timer']),
            this['pendingReq' + 'uests'][_0x33daa6(0x2aa)](_0x25119c),
            _0x4daee1['ok'] === !(0xd * -0xb + -0x4c5 * 0x2 + -0x6 * -0x1af)
              ? _0x4b9ea1['reject'](new Error(_0x4daee1[_0x33daa6(0x215)] || _0x1dead2['QMlHn']))
              : _0x4b9ea1['resolve'](_0x4daee1[_0x33daa6(0x260)]));
        } catch {}
  }
  ['handleErro' + 'r'](_0x1af2f5) {
    this['cleanup'](_0x1af2f5);
  }
  ['handleClos' + 'e'](_0x571e8c) {
    const _0xd497bf = _0x245481;
    this['cleanup'](
      new Error(_0xd497bf(0x291) + '\x20helper\x20ex' + _0xd497bf(0x211) + 'code\x20' + _0x571e8c)
    );
  }
  [_0x245481(0x238)](_0x55385b) {
    const _0x2e31ac = _0x245481;
    (this[_0x2e31ac(0x2af) + 't']?.(_0x55385b),
      (this[_0x2e31ac(0x255) + 'se'] = null),
      (this[_0x2e31ac(0x254) + 've'] = void (0x467 + -0x2424 + 0x1fbd)),
      (this[_0x2e31ac(0x2af) + 't'] = void (0x1807 + 0x19db + 0x5 * -0x9fa)));
    for (const _0x2327d6 of this['pendingReq' + 'uests']['values']())
      (clearTimeout(_0x2327d6['timer']), _0x2327d6['reject'](_0x55385b));
    (this[_0x2e31ac(0x2c3) + 'uests']['clear'](),
      this[_0x2e31ac(0x28f)] &&
        (this[_0x2e31ac(0x28f)]['kill'](), (this[_0x2e31ac(0x28f)] = null)));
  }
  async ['send'](_0x4637e3, _0x4644f3) {
    const _0x6dddec = _0x245481,
      _0x1c62ef = {
        nfiqw: function (_0x4ae2fb, _0x27a275) {
          return _0x4ae2fb === _0x27a275;
        },
        EBnRO: function (_0x3fff40, _0x1efb9f) {
          return _0x3fff40 - _0x1efb9f;
        },
      };
    for (
      let _0x491c85 = -0x1 * 0x1d95 + -0x2193 + 0x8 * 0x7e5;
      _0x491c85 < this[_0x6dddec(0x225) + 'tempts'];
      _0x491c85++
    )
      try {
        await this['ensureStar' + _0x6dddec(0x277)]();
        break;
      } catch (_0xa2055) {
        if (
          _0x1c62ef[_0x6dddec(0x1fa)](
            _0x491c85,
            _0x1c62ef[_0x6dddec(0x228)](
              this[_0x6dddec(0x225) + 'tempts'],
              0x5 + 0x4c9 + 0x1 * -0x4cd
            )
          )
        )
          throw _0xa2055;
        await delay(
          (0x24ab + 0xec2 + 0x367 * -0xf) * (_0x491c85 + (-0x6d * -0x23 + 0x40 + -0xf26))
        );
      }
    if (!this['child']?.[_0x6dddec(0x2c4)])
      throw new Error('Persistent' + _0x6dddec(0x1f0) + _0x6dddec(0x231) + 'e');
    const _0x2a08b9 = crypto_1['default'][_0x6dddec(0x2b9)]();
    return new Promise((_0x1ef800, _0x569c45) => {
      const _0x3c99cc = _0x6dddec,
        _0x3d5ee2 = setTimeout(() => {
          const _0x3ee007 = _0x2c09;
          (this['pendingReq' + _0x3ee007(0x1f9)]['delete'](_0x2a08b9),
            _0x569c45(
              new Error(
                _0x3ee007(0x291) + _0x3ee007(0x2b2) + _0x3ee007(0x29c) + 'r\x20' + _0x4644f3 + 'ms'
              )
            ));
        }, _0x4644f3);
      this[_0x3c99cc(0x2c3) + _0x3c99cc(0x1f9)]['set'](_0x2a08b9, {
        resolve: _0x1ef800,
        reject: _0x569c45,
        timer: _0x3d5ee2,
      });
      const _0x18493c = JSON[_0x3c99cc(0x2a8)]({
        id: _0x2a08b9,
        configPath: this[_0x3c99cc(0x204)],
        timeoutMs: _0x4644f3,
        request: _0x4637e3,
      });
      this['child'][_0x3c99cc(0x2c4)][_0x3c99cc(0x278)](_0x18493c + '\x0a');
    });
  }
  [_0x245481(0x28a)]() {
    const _0x41e1c9 = _0x245481,
      _0x276234 = { JAKQV: _0x41e1c9(0x29e) + _0x41e1c9(0x1fe) };
    this['cleanup'](new Error(_0x276234[_0x41e1c9(0x1ee)]));
  }
}
const persistentHelpers = new Map(),
  getPersistentHelper = (_0x106251, _0x1acc5b) => {
    const _0x2acef0 = _0x245481,
      _0x3ac5a2 = _0x106251 + ':' + _0x1acc5b;
    return (
      persistentHelpers['has'](_0x3ac5a2) ||
        persistentHelpers['set'](_0x3ac5a2, new PersistentHelper(_0x106251, _0x1acc5b)),
      persistentHelpers[_0x2acef0(0x2b1)](_0x3ac5a2)
    );
  },
  resetPersistentHelper = (_0x238982, _0x15fa05) => {
    const _0xeb7981 = _0x238982 + ':' + _0x15fa05,
      _0x5e7dc0 = persistentHelpers['get'](_0xeb7981);
    _0x5e7dc0 && (_0x5e7dc0['destroy'](), persistentHelpers['delete'](_0xeb7981));
  },
  runHelperOnce = async (_0x55ef48, _0x51c8ab, _0x30a08b) =>
    new Promise((_0x121110, _0x95b85f) => {
      const _0xf3d6d5 = _0x245481,
        _0x37816e = {
          DSujB: function (_0x2832f8, _0x1b2be1) {
            return _0x2832f8(_0x1b2be1);
          },
          grxnv: _0xf3d6d5(0x27c),
          iMCUI: function (_0x417058, _0x36c9d7) {
            return _0x417058 === _0x36c9d7;
          },
          LlCOy: function (_0x311670, _0x2bf83c) {
            return _0x311670 === _0x2bf83c;
          },
          VBAqD: function (_0x9dd62a, _0x1f23dc) {
            return _0x9dd62a(_0x1f23dc);
          },
          PKehF: 'Local\x20SDK\x20' + 'IPC\x20helper' + '\x20error',
          LiAUr: _0xf3d6d5(0x27b),
        },
        _0x51938d = (0x1bbe + -0x3 * 0x79f + -0x4e1, child_process_1['spawn'])(
          _0x55ef48,
          [],
          withWindowsHide({ stdio: ['pipe', 'pipe', _0xf3d6d5(0x212)] })
        ),
        _0x52b03d = [],
        _0x22ae38 = [];
      let _0xea1451 = !(0x23eb + -0xd * -0xe2 + -0x2f64);
      const _0x3482a6 = _0x3c01dd => {
          const _0x3e18c7 = _0xf3d6d5;
          _0xea1451 ||
            ((_0xea1451 = !(0x47f + 0x652 + 0x3 * -0x39b)),
            _0x37816e[_0x3e18c7(0x219)](_0x121110, _0x3c01dd));
        },
        _0x17d056 = setTimeout(() => {
          const _0x11694d = _0xf3d6d5;
          (_0x51938d['kill']('SIGKILL'),
            _0x3482a6({
              ok: !(-0x503 + 0x1 * 0x1b1 + -0x17 * -0x25),
              error:
                _0x11694d(0x2ae) +
                _0x11694d(0x2c0) +
                _0x11694d(0x2b8) +
                'fter\x20' +
                _0x30a08b +
                'ms',
              retryable: !(0x24e4 + -0x107c + -0x4 * 0x51a),
            }));
        }, _0x30a08b);
      if (!_0x51938d[_0xf3d6d5(0x2a4)] || !_0x51938d['stderr'] || !_0x51938d['stdin']) {
        (clearTimeout(_0x17d056),
          _0x51938d['kill']('SIGKILL'),
          _0x37816e[_0xf3d6d5(0x230)](_0x3482a6, {
            ok: !(-0x1 * -0x1795 + 0x134e * -0x2 + 0x2 * 0x784),
            error:
              _0xf3d6d5(0x2ae) +
              _0xf3d6d5(0x2c0) +
              _0xf3d6d5(0x28c) +
              '\x20initializ' +
              'e\x20stdio\x20pi' +
              'pes',
            retryable: !(0x1d71 + -0xdf9 * -0x2 + -0x3963),
          }));
        return;
      }
      (_0x51938d[_0xf3d6d5(0x2a4)]['on'](_0xf3d6d5(0x27b), _0x1f1387 => {
        const _0x8d7072 = _0xf3d6d5;
        _0x52b03d[_0x8d7072(0x256)](Buffer['from'](_0x1f1387));
      }),
        _0x51938d[_0xf3d6d5(0x25d)]['on'](_0x37816e[_0xf3d6d5(0x2c1)], _0x3ad49e => {
          const _0x53a644 = _0xf3d6d5;
          _0x22ae38[_0x53a644(0x256)](Buffer[_0x53a644(0x269)](_0x3ad49e));
        }),
        _0x51938d['on']('error', _0x3416b6 => {
          (clearTimeout(_0x17d056), _0x95b85f(_0x3416b6));
        }),
        _0x51938d['on']('close', _0x2bcf62 => {
          const _0x18a775 = _0xf3d6d5;
          clearTimeout(_0x17d056);
          const _0xf687ea = Buffer['concat'](_0x52b03d)
              ['toString'](_0x37816e[_0x18a775(0x245)])
              ['trim'](),
            _0x507467 = Buffer['concat'](_0x22ae38)[_0x18a775(0x21d)]('utf8')['trim']();
          if (!_0xf687ea) {
            const _0x2435ba = _0x507467 ? ':\x20' + _0x507467 : '';
            _0x3482a6({
              ok: _0x37816e['iMCUI'](_0x2bcf62, 0x5 * -0x409 + 0x1e17 + 0x9ea * -0x1),
              exitCode: _0x2bcf62,
              error:
                _0x2bcf62 === 0x1 * -0x26ee + 0x2606 * 0x1 + 0xe8
                  ? void (-0x631 * 0x4 + 0x158 + -0xbb6 * -0x2)
                  : _0x18a775(0x2ae) +
                    'IPC\x20helper' +
                    '\x20exited\x20wi' +
                    _0x18a775(0x203) +
                    _0x2bcf62 +
                    _0x2435ba,
              stderr: _0x507467,
            });
            return;
          }
          try {
            const _0x97df1e = JSON[_0x18a775(0x289)](_0xf687ea);
            if (
              _0x37816e[_0x18a775(0x240)](_0x97df1e?.['ok'], !(-0x255f + 0xee * 0x29 + 0x5f * -0x2))
            ) {
              _0x37816e[_0x18a775(0x230)](_0x3482a6, {
                ok: !(-0x2a5 * 0x4 + 0x2545 * 0x1 + 0xe * -0x1e8),
                error: _0x97df1e?.[_0x18a775(0x215)] || _0x37816e[_0x18a775(0x268)],
                retryable: !!_0x97df1e?.['retryable'],
                stdout: _0xf687ea,
                stderr: _0x507467,
                exitCode: _0x2bcf62,
              });
              return;
            }
            _0x3482a6({
              ok: !(0x1f2b + 0x2675 + 0x10 * -0x45a),
              result: _0x97df1e?.[_0x18a775(0x260)],
              stdout: _0xf687ea,
              stderr: _0x507467,
              exitCode: _0x2bcf62,
            });
          } catch {
            _0x3482a6({
              ok: !(-0x7 * 0x377 + -0x51b * 0x1 + 0x1d5d),
              error:
                _0x18a775(0x2ae) +
                _0x18a775(0x2c0) +
                _0x18a775(0x236) +
                _0x18a775(0x242) +
                _0x18a775(0x25f),
              stdout: _0xf687ea,
              stderr: _0x507467,
              exitCode: _0x2bcf62,
            });
          }
        }),
        _0x51938d['stdin'][_0xf3d6d5(0x278)](_0x51c8ab),
        _0x51938d['stdin'][_0xf3d6d5(0x2a6)]());
    }),
  usePersistentHelper = () => {
    const _0x347f46 = _0x245481,
      _0x4722a5 = {
        EOEVo: function (_0x170e31, _0x4bcda9) {
          return _0x170e31 === _0x4bcda9;
        },
        NzCsk: 'yes',
      },
      _0x43e4ec = ('' + (process['env'][_0x347f46(0x2c2) + 'PERSISTENT' + _0x347f46(0x216)] ?? '1'))
        ['trim']()
        [_0x347f46(0x232) + 'e']();
    return (
      _0x4722a5[_0x347f46(0x28b)](_0x43e4ec, '1') ||
      _0x43e4ec === 'true' ||
      _0x43e4ec === _0x4722a5['NzCsk']
    );
  },
  callViaHelper = async (_0x47b39d, _0x4b3ba4, _0x28b0c4) => {
    const _0x3e9f90 = _0x245481,
      _0x5a1a5d = {
        Dtiit: function (_0x7ac16, _0x48aca2) {
          return _0x7ac16(_0x48aca2);
        },
        qZSNP: function (_0x418c04) {
          return _0x418c04();
        },
        zttOa: function (_0x5e6255, _0x1fc953, _0x4db60d) {
          return _0x5e6255(_0x1fc953, _0x4db60d);
        },
        IMbNl: function (_0x1a2c5b, _0x34064f) {
          return _0x1a2c5b <= _0x34064f;
        },
        yTPul: function (_0xa22815, _0x220442, _0x37b90c, _0x2eb529) {
          return _0xa22815(_0x220442, _0x37b90c, _0x2eb529);
        },
        PWiww: '\x20|\x20',
        CPwvS: function (_0x4748cc, _0x2a89c3) {
          return _0x4748cc * _0x2a89c3;
        },
        WHwcK:
          'Local\x20SDK\x20' + _0x3e9f90(0x2c0) + _0x3e9f90(0x297) + _0x3e9f90(0x296) + 'usted.',
      },
      _0x27d25d = loadConfig(_0x4b3ba4),
      _0x427ec7 = _0x5a1a5d[_0x3e9f90(0x234)](resolveHelperPath, _0x27d25d);
    if (!_0x427ec7 || !fs_1[_0x3e9f90(0x206)][_0x3e9f90(0x244)](_0x427ec7))
      throw new Error(_0x3e9f90(0x2ae) + 'IPC\x20helper' + _0x3e9f90(0x23d) + _0x3e9f90(0x247));
    if (_0x5a1a5d[_0x3e9f90(0x27f)](usePersistentHelper)) {
      const _0x4b3934 = getPersistentHelper(_0x427ec7, _0x4b3ba4);
      try {
        return await _0x4b3934[_0x3e9f90(0x239)](_0x47b39d, _0x28b0c4);
      } catch (_0x376ccb) {
        const _0x3e382e =
          _0x376ccb instanceof Error ? _0x376ccb[_0x3e9f90(0x295)] : String(_0x376ccb);
        if (shouldRestartHelper(_0x3e382e))
          return (
            _0x5a1a5d['zttOa'](resetPersistentHelper, _0x427ec7, _0x4b3ba4),
            await getPersistentHelper(_0x427ec7, _0x4b3ba4)['send'](_0x47b39d, _0x28b0c4)
          );
        throw _0x376ccb;
      }
    }
    const _0x2e9c71 = 0xef * 0xf + 0x1439 + -0x2235,
      _0x2d8fc1 = JSON[_0x3e9f90(0x2a8)]({
        configPath: _0x4b3ba4,
        timeoutMs: _0x28b0c4,
        request: _0x47b39d,
      });
    for (
      let _0x1516ae = -0x1153 + 0x1b6b + -0xa17;
      _0x5a1a5d[_0x3e9f90(0x259)](_0x1516ae, _0x2e9c71);
      _0x1516ae += 0x1cf4 + -0x1764 + -0x58f
    ) {
      const _0x31abc0 = await _0x5a1a5d[_0x3e9f90(0x2c5)](
        runHelperOnce,
        _0x427ec7,
        _0x2d8fc1,
        _0x28b0c4
      );
      if (_0x31abc0['ok']) return _0x31abc0[_0x3e9f90(0x260)];
      const _0x5b93d4 = [
        _0x31abc0[_0x3e9f90(0x215)] || 'Local\x20SDK\x20' + _0x3e9f90(0x2c0) + _0x3e9f90(0x249),
        _0x31abc0[_0x3e9f90(0x25d)] ? _0x3e9f90(0x2a5) + _0x31abc0[_0x3e9f90(0x25d)] : '',
        _0x31abc0['stdout'] ? 'stdout:\x20' + _0x31abc0[_0x3e9f90(0x2a4)] : '',
      ]
        [_0x3e9f90(0x21b)](Boolean)
        ['join'](_0x5a1a5d['PWiww']);
      if ((_0x31abc0[_0x3e9f90(0x20c)] || shouldRetryHelper(_0x5b93d4)) && _0x1516ae < _0x2e9c71) {
        await delay(_0x5a1a5d['CPwvS'](0x3 * -0x699 + -0x1d08 + 0x15 * 0x26b, _0x1516ae));
        continue;
      }
      throw new Error(_0x5b93d4);
    }
    throw new Error(_0x5a1a5d[_0x3e9f90(0x208)]);
  },
  shouldLogIpc = () => {
    const _0x418713 = _0x245481,
      _0x143582 = { vHjrp: 'true' },
      _0x41ade0 = ('' + (process['env']['AGLIT_SDK_' + 'LOG_IPC_RE' + 'QUESTS'] ?? ''))
        ['trim']()
        [_0x418713(0x232) + 'e']();
    return _0x41ade0 === '1' || _0x41ade0 === _0x143582['vHjrp'] || _0x41ade0 === _0x418713(0x23f);
  },
  allowSocketFallback = () => {
    const _0x4c0ab5 = _0x245481,
      _0x190945 = { TLCvm: 'true', BJnrv: _0x4c0ab5(0x23f) },
      _0x29145f = ('' +
        (process[_0x4c0ab5(0x22b)]['AGLIT_SDK_' + 'ALLOW_SOCK' + 'ET_FALLBAC' + 'K'] ?? ''))
        ['trim']()
        [_0x4c0ab5(0x232) + 'e']();
    return (
      _0x29145f === '1' || _0x29145f === _0x190945['TLCvm'] || _0x29145f === _0x190945['BJnrv']
    );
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
    0xa1 * -0xe + 0x3 + 0x961,
    -0x2 * -0x11b + -0x2b * 0x23 + 0x509,
    0x2 * 0x1c7 + -0x17e7 + 0x1 * 0x1715,
  ],
  shouldRetrySocket = _0x456abd =>
    SOCKET_RETRYABLE_PATTERNS[_0x245481(0x1ef)](_0x462f12 => _0x462f12['test'](_0x456abd)),
  isSocketPermissionError = _0x56a883 => {
    const _0x147276 = _0x245481,
      _0x380936 = {
        rLsew: function (_0x3328eb, _0x21f82a) {
          return _0x3328eb == _0x21f82a;
        },
        HKLAm: _0x147276(0x22d),
        aPHns: function (_0x1a4245, _0x391f25) {
          return _0x1a4245 in _0x391f25;
        },
        QuLoU: function (_0x55a483, _0x2ec5b7) {
          return _0x55a483 === _0x2ec5b7;
        },
      },
      _0x3d0f99 =
        _0x56a883 instanceof Error
          ? _0x56a883['message']
          : _0x56a883 &&
              _0x380936['rLsew'](typeof _0x56a883, _0x380936[_0x147276(0x2ba)]) &&
              _0x147276(0x295) in _0x56a883
            ? String(_0x56a883['message'])
            : String(_0x56a883 ?? ''),
      _0x32465b =
        _0x56a883 && typeof _0x56a883 == _0x380936['HKLAm'] && _0x380936['aPHns']('code', _0x56a883)
          ? String(_0x56a883[_0x147276(0x24c)] || '')
          : '';
    return (
      _0x380936[_0x147276(0x1f8)](_0x32465b, 'EPERM') ||
      _0x32465b === 'EACCES' ||
      /operation not permitted/i['test'](_0x3d0f99) ||
      /permission denied/i['test'](_0x3d0f99)
    );
  },
  isHelperMissingError = _0x4ccbf4 => {
    const _0x441563 = _0x245481,
      _0x2ff414 = {
        BsqEU: function (_0x2abee7, _0x2d55f3) {
          return _0x2abee7 != _0x2d55f3;
        },
        sdPli: function (_0x3b1fc2, _0x3381eb) {
          return _0x3b1fc2 === _0x3381eb;
        },
        CBOCL: 'ENOENT',
      };
    if (!_0x4ccbf4 || _0x2ff414[_0x441563(0x1ff)](typeof _0x4ccbf4, _0x441563(0x22d)))
      return !(-0xbc1 * 0x1 + -0x150a + 0x20cc);
    const _0x4a7b44 = _0x4ccbf4[_0x441563(0x295)] || '',
      _0xa5bc07 = _0x4ccbf4['code'] || '';
    return (
      _0x4a7b44[_0x441563(0x262)]('helper\x20not' + _0x441563(0x29d)) ||
      _0x4a7b44[_0x441563(0x262)](_0x441563(0x2bf)) ||
      _0x2ff414['sdPli'](_0xa5bc07, _0x2ff414['CBOCL'])
    );
  },
  createIpcFetch = _0x1c1f4b => async (_0x43787c, _0x5ea92b) => {
    const _0x5e943a = _0x245481,
      _0x3b5111 =
        typeof _0x43787c == 'string' ? new URL(_0x43787c) : new URL(_0x43787c[_0x5e943a(0x21d)]()),
      _0x288af6 = (_0x5ea92b?.[_0x5e943a(0x280)] ?? 'GET')[_0x5e943a(0x20e) + 'e'](),
      _0x5f27bc = normalizeHeaders(_0x5ea92b?.['headers']),
      _0x3bca29 = await parseRequestBody(
        _0x5ea92b?.['body'] ?? void (-0x5 * 0x6b6 + 0x1ae4 + -0x6aa * -0x1),
        _0x5f27bc
      ),
      _0x972004 = await callLocalSdkIpc(
        {
          method: _0x288af6,
          path: '' + _0x3b5111[_0x5e943a(0x2bd)] + _0x3b5111['search'],
          body: _0x3bca29,
          headers: _0x5f27bc,
        },
        _0x1c1f4b
      );
    return buildResponse(_0x972004, -0x1e41 * -0x1 + -0x1 * -0x1a51 + -0x1 * 0x37ca);
  };
exports['createIpcF' + _0x245481(0x26d)] = createIpcFetch;
class PersistentIpcConnection {
  constructor(_0x5f41f2) {
    const _0x5659da = _0x245481;
    ((this[_0x5659da(0x204)] = _0x5f41f2),
      (this['socket'] = null),
      (this[_0x5659da(0x252) + _0x5659da(0x2ad)] = new Map()),
      (this[_0x5659da(0x284)] = ''),
      (this[_0x5659da(0x255) + 'se'] = null),
      (this[_0x5659da(0x294) + _0x5659da(0x223)] = null),
      (this[_0x5659da(0x222)] = loadConfig(_0x5f41f2)));
  }
  [_0x245481(0x287) + 'ig']() {
    const _0x6d0d4e = _0x245481,
      _0x41d8e8 = {
        fjZUb: function (_0x11c506, _0x143518) {
          return _0x11c506(_0x143518);
        },
        vQHWB: function (_0x3de07d, _0x3d7bc6) {
          return _0x3de07d !== _0x3d7bc6;
        },
      },
      _0x415851 = _0x41d8e8[_0x6d0d4e(0x28d)](loadConfig, this[_0x6d0d4e(0x204)]);
    (!this[_0x6d0d4e(0x222)] ||
      _0x415851[_0x6d0d4e(0x220)] !== this[_0x6d0d4e(0x222)]['endpoint'] ||
      _0x41d8e8[_0x6d0d4e(0x25b)](_0x415851[_0x6d0d4e(0x213)], this['config']['token'])) &&
      ((this[_0x6d0d4e(0x222)] = _0x415851), this[_0x6d0d4e(0x27d)]());
  }
  [_0x245481(0x27d)]() {
    const _0x57b778 = _0x245481;
    (this['socket'] &&
      (this[_0x57b778(0x233)][_0x57b778(0x28a)](), (this[_0x57b778(0x233)] = null)),
      this[_0x57b778(0x2af) + 't'] &&
        this[_0x57b778(0x2af) + 't'](
          new Error('Local\x20SDK\x20' + 'IPC\x20connec' + _0x57b778(0x201))
        ),
      this[_0x57b778(0x294) + _0x57b778(0x223)] &&
        (clearTimeout(this[_0x57b778(0x294) + 'imer']),
        (this['handshakeT' + _0x57b778(0x223)] = null)),
      (this['readyPromi' + 'se'] = null),
      (this[_0x57b778(0x254) + 've'] = void (-0x1 * 0xf31 + -0x3 * 0xa26 + 0x2da3)),
      (this[_0x57b778(0x2af) + 't'] = void (0x9 * 0x2a5 + 0x1a7d + 0x52 * -0x9d)));
  }
  ['ensureConn' + 'ected']() {
    const _0x558917 = _0x245481,
      _0x8751ca = { Durhs: _0x558917(0x27c), eGRyr: 'connect' };
    if (this[_0x558917(0x255) + 'se']) return this['readyPromi' + 'se'];
    if ((this['ensureConf' + 'ig'](), !this[_0x558917(0x233)])) {
      if (!this[_0x558917(0x222)][_0x558917(0x220)])
        throw new Error(_0x558917(0x2ae) + 'IPC\x20endpoi' + _0x558917(0x20a) + '.');
      ((this['socket'] = net_1[_0x558917(0x206)][_0x558917(0x299) + _0x558917(0x257)](
        this[_0x558917(0x222)]['endpoint']
      )),
        this[_0x558917(0x233)][_0x558917(0x29a) + 'g'](_0x8751ca[_0x558917(0x2a9)]),
        this['socket']['on'](_0x8751ca['eGRyr'], () => this[_0x558917(0x2b6) + _0x558917(0x1f1)]()),
        this['socket']['on']('data', _0x5687e0 => this['handleData'](_0x5687e0)),
        this[_0x558917(0x233)]['on']('error', _0x3238c0 => this[_0x558917(0x229) + 'r'](_0x3238c0)),
        this['socket']['on'](_0x558917(0x1fc), () => this[_0x558917(0x253) + 'e']()));
    }
    return (
      (this['readyPromi' + 'se'] = new Promise((_0x5eecf4, _0x4fcf82) => {
        const _0x445b9f = _0x558917;
        ((this['readyResol' + 've'] = _0x5eecf4), (this[_0x445b9f(0x2af) + 't'] = _0x4fcf82));
      })),
      (this['handshakeT' + _0x558917(0x223)] = setTimeout(() => {
        const _0x1e342e = _0x558917,
          _0x2b4127 = new Error(
            'Local\x20SDK\x20' +
              _0x1e342e(0x23a) +
              'ake\x20timeou' +
              't\x20after\x20' +
              HANDSHAKE_TIMEOUT_MS +
              'ms'
          );
        (this['cleanup'](_0x2b4127), this[_0x1e342e(0x2af) + 't']?.(_0x2b4127));
      }, HANDSHAKE_TIMEOUT_MS)),
      this[_0x558917(0x255) + 'se']
    );
  }
  ['sendHandsh' + 'ake']() {
    const _0x4b2d5e = _0x245481;
    if (this[_0x4b2d5e(0x233)]) {
      if (!this['config'][_0x4b2d5e(0x213)]) {
        this['handleErro' + 'r'](new Error(_0x4b2d5e(0x2ae) + _0x4b2d5e(0x2c6) + _0x4b2d5e(0x26f)));
        return;
      }
      this['socket']['write'](
        JSON['stringify']({ type: HANDSHAKE_TYPE, token: this['config'][_0x4b2d5e(0x213)] }) +
          '\x0a'
      );
    }
  }
  [_0x245481(0x24b)](_0x4aa77c) {
    const _0x44f9d3 = _0x245481,
      _0x392b80 = {
        XmyDu: function (_0xa42082, _0xe04cd0) {
          return _0xa42082 === _0xe04cd0;
        },
        DRORJ: function (_0x4802ce, _0x28a2db) {
          return _0x4802ce(_0x28a2db);
        },
        DuWYg: function (_0x3dfc4d, _0x392e60) {
          return _0x3dfc4d(_0x392e60);
        },
        THvBH: function (_0xd0bc63, _0x42ca86) {
          return _0xd0bc63 === _0x42ca86;
        },
        uUakI: 'Local\x20SDK\x20' + _0x44f9d3(0x227),
      },
      _0x96e48a =
        typeof _0x4aa77c == _0x44f9d3(0x1fd)
          ? _0x4aa77c
          : _0x4aa77c[_0x44f9d3(0x21d)](_0x44f9d3(0x27c));
    this['buffer'] += _0x96e48a;
    const _0xa43d2d = this['buffer'][_0x44f9d3(0x2b3)]('\x0a');
    this[_0x44f9d3(0x284)] = _0xa43d2d[_0x44f9d3(0x271)]() ?? '';
    for (const _0x3312df of _0xa43d2d) {
      if (!_0x3312df[_0x44f9d3(0x22a)]()) continue;
      let _0x293d1e;
      try {
        _0x293d1e = JSON[_0x44f9d3(0x289)](_0x3312df);
      } catch (_0x24f0e7) {
        this['handleErro' + 'r'](_0x24f0e7);
        continue;
      }
      if (_0x392b80['XmyDu'](_0x293d1e[_0x44f9d3(0x274)], HANDSHAKE_TYPE)) {
        _0x293d1e['ok'] === !(0x249f + 0x1f2e + -0x43cd)
          ? (this['handshakeT' + _0x44f9d3(0x223)] &&
              (clearTimeout(this['handshakeT' + 'imer']), (this['handshakeT' + 'imer'] = null)),
            this['readyResol' + 've']?.())
          : (this['handshakeT' + 'imer'] &&
              (clearTimeout(this[_0x44f9d3(0x294) + 'imer']),
              (this[_0x44f9d3(0x294) + _0x44f9d3(0x223)] = null)),
            this['readyRejec' + 't']?.(
              new Error(
                _0x293d1e[_0x44f9d3(0x215)] ||
                  'Local\x20SDK\x20' + _0x44f9d3(0x23a) + 'ake\x20reject' + 'ed'
              )
            ),
            this[_0x44f9d3(0x27d)]());
        continue;
      }
      const _0x5f4082 =
        typeof _0x293d1e['id'] == 'string'
          ? _0x293d1e['id']
          : _0x392b80[_0x44f9d3(0x2b5)](String, _0x293d1e['id'] ?? '');
      if (!_0x5f4082) continue;
      const _0x2b8620 = this['pendingRes' + _0x44f9d3(0x2ad)][_0x44f9d3(0x2b1)](_0x5f4082);
      if (_0x2b8620) {
        if (
          (_0x392b80['DuWYg'](clearTimeout, _0x2b8620[_0x44f9d3(0x288)]),
          this['pendingRes' + 'ponses']['delete'](_0x5f4082),
          _0x392b80['THvBH'](_0x293d1e['ok'], !(-0x264a * -0x1 + -0x2264 + -0x3e5)))
        ) {
          _0x2b8620[_0x44f9d3(0x1fb)](new Error(_0x293d1e[_0x44f9d3(0x215)] || _0x392b80['uUakI']));
          continue;
        }
        _0x2b8620['resolve'](_0x293d1e['result']);
      }
    }
  }
  ['handleErro' + 'r'](_0x360ec0) {
    const _0x499f64 = _0x245481;
    this[_0x499f64(0x238)](_0x360ec0);
  }
  ['handleClos' + 'e']() {
    const _0x2f8b12 = _0x245481,
      _0x599efe = { cMIqU: 'Local\x20SDK\x20' + _0x2f8b12(0x27e) + _0x2f8b12(0x1f6) + 'd' };
    this[_0x2f8b12(0x238)](new Error(_0x599efe['cMIqU']));
  }
  [_0x245481(0x238)](_0x4b914d) {
    const _0x9ac6ac = _0x245481;
    (this['socket'] &&
      (this[_0x9ac6ac(0x233)][_0x9ac6ac(0x28a)](), (this[_0x9ac6ac(0x233)] = null)),
      this[_0x9ac6ac(0x294) + _0x9ac6ac(0x223)] &&
        (clearTimeout(this[_0x9ac6ac(0x294) + 'imer']), (this['handshakeT' + 'imer'] = null)),
      (this['readyPromi' + 'se'] = null),
      (this['readyResol' + 've'] = void (0x2406 + -0x13c9 + -0x103d)),
      (this['readyRejec' + 't'] = void (0x1900 + 0x1 * 0xc86 + -0x2586)));
    for (const _0x1a6959 of this['pendingRes' + _0x9ac6ac(0x2ad)][_0x9ac6ac(0x29b)]())
      (clearTimeout(_0x1a6959[_0x9ac6ac(0x288)]), _0x1a6959['reject'](_0x4b914d));
    this[_0x9ac6ac(0x252) + _0x9ac6ac(0x2ad)][_0x9ac6ac(0x26a)]();
  }
  ['close']() {
    const _0x168acb = _0x245481,
      _0x369776 = {
        bzQOn: 'Local\x20SDK\x20' + 'IPC\x20connec' + 'tion\x20close' + _0x168acb(0x29f) + 't',
      };
    this['cleanup'](new Error(_0x369776[_0x168acb(0x207)]));
  }
  async ['send'](_0x32a68d, _0xfc9934) {
    const _0x2a30d4 = _0x245481;
    if ((await this['ensureConn' + 'ected'](), !this[_0x2a30d4(0x233)]))
      throw new Error(
        'Local\x20SDK\x20' + _0x2a30d4(0x27e) + _0x2a30d4(0x2b4) + 't\x20availabl' + 'e'
      );
    return new Promise((_0x1b3b1d, _0x28a603) => {
      const _0x509b5a = _0x32a68d['id'],
        _0xbafd34 = setTimeout(() => {
          const _0x41f641 = _0x2c09;
          this[_0x41f641(0x252) + _0x41f641(0x2ad)]['delete'](_0x509b5a);
          const _0x2ba72b = new Error(
            _0x41f641(0x2ae) + _0x41f641(0x200) + 't\x20after\x20' + _0xfc9934 + 'ms'
          );
          (this[_0x41f641(0x238)](_0x2ba72b), _0x28a603(_0x2ba72b));
        }, _0xfc9934);
      (this['pendingRes' + 'ponses']['set'](_0x509b5a, {
        resolve: _0x1b3b1d,
        reject: _0x28a603,
        timer: _0xbafd34,
      }),
        this['socket']['write'](JSON['stringify'](_0x32a68d) + '\x0a'));
    });
  }
}
const connectionPool = new Map(),
  closeLocalSdkIpcConnections = () => {
    const _0xdbf498 = _0x245481;
    for (const _0x24749e of connectionPool['values']()) _0x24749e[_0xdbf498(0x1fc)]();
    connectionPool['clear']();
    for (const _0x251fcd of persistentHelpers['values']()) _0x251fcd['destroy']();
    persistentHelpers['clear']();
  };
exports['closeLocal' + 'SdkIpcConn' + _0x245481(0x286)] = closeLocalSdkIpcConnections;
const getConnection = _0x4f19ea => (
    connectionPool['has'](_0x4f19ea) ||
      connectionPool[_0x245481(0x24f)](_0x4f19ea, new PersistentIpcConnection(_0x4f19ea)),
    connectionPool['get'](_0x4f19ea)
  ),
  resetConnection = _0x273ebe => {
    const _0x2ae18f = _0x245481,
      _0x1a43d3 = connectionPool[_0x2ae18f(0x2b1)](_0x273ebe);
    _0x1a43d3 && (_0x1a43d3[_0x2ae18f(0x1fc)](), connectionPool['delete'](_0x273ebe));
  };
async function callLocalSdkIpc(_0x407992, _0x14189b) {
  const _0x1689fa = _0x245481,
    _0x2e71d6 = {
      mZYJy: _0x1689fa(0x26c),
      NAbMn: function (_0x51c23b) {
        return _0x51c23b();
      },
      QfRay: function (_0x5603c7, _0xdcb54e, _0x23282d, _0x34959a) {
        return _0x5603c7(_0xdcb54e, _0x23282d, _0x34959a);
      },
      oeWCD: function (_0x13d1bd, _0x22270f) {
        return _0x13d1bd(_0x22270f);
      },
      OubSa: function (_0x37d3d7, _0x155b80) {
        return _0x37d3d7 + _0x155b80;
      },
      McmCf: function (_0x2fd21a, _0x3139ea) {
        return _0x2fd21a(_0x3139ea);
      },
      gpwNx: function (_0x2a59fd, _0x448b61) {
        return _0x2a59fd instanceof _0x448b61;
      },
      VJIiG: function (_0x26768d, _0x436204) {
        return _0x26768d - _0x436204;
      },
    };
  shouldLogIpc() &&
    console['error']('[sdk-ipc]\x20' + _0x1689fa(0x24e), {
      method: _0x407992['method'],
      path: _0x407992[_0x1689fa(0x292)],
    });
  const _0x48203c = resolveConfigPath(_0x14189b?.[_0x1689fa(0x204)]),
    _0xc9b3a7 = _0x14189b?.[_0x1689fa(0x24a)] ?? DEFAULT_TIMEOUT_MS,
    _0x5bf59f = loadConfig(_0x48203c),
    _0x38a0fa = resolveHelperPath(_0x5bf59f),
    _0x5d23e8 = !!(_0x38a0fa && fs_1[_0x1689fa(0x206)]['existsSync'](_0x38a0fa));
  if (
    isMacOs &&
    !shouldBypassHelper() &&
    (_0x5bf59f[_0x1689fa(0x21c)] === _0x2e71d6['mZYJy'] ||
      (_0x2e71d6[_0x1689fa(0x2ab)](shouldForceHelper) && _0x5d23e8))
  )
    try {
      return await _0x2e71d6[_0x1689fa(0x237)](callViaHelper, _0x407992, _0x48203c, _0xc9b3a7);
    } catch (_0x359551) {
      if (!allowSocketFallback() || !_0x2e71d6[_0x1689fa(0x1f3)](isHelperMissingError, _0x359551))
        throw _0x359551;
    }
  const _0x409bca = {
      id:
        typeof crypto_1['default'][_0x1689fa(0x2b9)] == 'function'
          ? crypto_1[_0x1689fa(0x206)]['randomUUID']()
          : crypto_1[_0x1689fa(0x206)]
              [_0x1689fa(0x2a0) + 's'](0x1b3 * -0x2 + -0x10d6 + 0x144c)
              ['toString']('hex'),
      request: _0x407992,
    },
    _0x4c98e4 = _0x2e71d6[_0x1689fa(0x1f7)](
      SOCKET_RETRY_DELAYS_MS[_0x1689fa(0x270)],
      0xf * 0x241 + 0x1 * -0x14ee + -0xce0
    );
  for (
    let _0x129942 = -0x1ea + 0x3 * -0x1ee + 0x7b5;
    _0x129942 <= _0x4c98e4;
    _0x129942 += -0xa73 + 0x2518 + 0x16 * -0x136
  ) {
    const _0x22c957 = _0x2e71d6[_0x1689fa(0x25c)](getConnection, _0x48203c);
    try {
      return await _0x22c957['send'](_0x409bca, _0xc9b3a7);
    } catch (_0x184178) {
      if (isMacOs && _0x5d23e8 && isSocketPermissionError(_0x184178) && !shouldBypassHelper())
        return await callViaHelper(_0x407992, _0x48203c, _0xc9b3a7);
      const _0x3c228f = _0x2e71d6[_0x1689fa(0x214)](_0x184178, Error)
        ? _0x184178['message']
        : String(_0x184178);
      if (!(shouldRetrySocket(_0x3c228f) && _0x129942 < _0x4c98e4)) throw _0x184178;
      (resetConnection(_0x48203c),
        await delay(
          SOCKET_RETRY_DELAYS_MS[
            _0x2e71d6[_0x1689fa(0x28e)](_0x129942, -0x7df * -0x1 + 0xc2b + -0x17 * 0xdf)
          ] ??
            SOCKET_RETRY_DELAYS_MS['at'](-(0x1 * -0x24fb + 0x2dd * 0xb + -0x57d * -0x1)) ??
            -0x25a1 + 0x1e24 + 0x8a9
        ));
    }
  }
  throw new Error('Local\x20SDK\x20' + 'IPC\x20retry\x20' + 'attempts\x20e' + 'xhausted.');
}
function _0x2c09(_0x350fd0, _0x4e3628) {
  _0x350fd0 = _0x350fd0 - (-0x1 * 0x19e1 + -0x264e + -0x421d * -0x1);
  const _0x4ae429 = _0x3afc();
  let _0x170b19 = _0x4ae429[_0x350fd0];
  if (_0x2c09['zvvMFP'] === undefined) {
    var _0x5cd18c = function (_0x4cdc21) {
      const _0x5ea766 = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789+/=';
      let _0x20a8ec = '',
        _0x3b4ccc = '';
      for (
        let _0x15372d = 0xa08 + 0x4 * -0x540 + 0x6c * 0x1a,
          _0x186a07,
          _0x265de1,
          _0x561d8b = -0x11f * 0x10 + 0x1 * 0x2363 + -0x1173;
        (_0x265de1 = _0x4cdc21['charAt'](_0x561d8b++));
        ~_0x265de1 &&
        ((_0x186a07 =
          _0x15372d % (0x2 * 0x1259 + -0x1025 + -0x1489)
            ? _0x186a07 * (-0x16f9 * 0x1 + 0x1b02 + -0x3c9) + _0x265de1
            : _0x265de1),
        _0x15372d++ % (-0x1495 + 0x58 * 0x6b + 0x565 * -0x3))
          ? (_0x20a8ec += String['fromCharCode'](
              (0x5e6 * -0x6 + 0x1cc4 + 0x79f) &
                (_0x186a07 >>
                  ((-(-0x48f + -0xed7 + 0x1368) * _0x15372d) &
                    (0x58 * 0x19 + -0x824 + 0x37 * -0x2)))
            ))
          : -0x2 * 0x907 + -0x1b * -0x105 + 0x1e5 * -0x5
      ) {
        _0x265de1 = _0x5ea766['indexOf'](_0x265de1);
      }
      for (
        let _0x33dacf = 0xffd + -0x1f69 + 0xf6c, _0x522e6b = _0x20a8ec['length'];
        _0x33dacf < _0x522e6b;
        _0x33dacf++
      ) {
        _0x3b4ccc +=
          '%' +
          ('00' + _0x20a8ec['charCodeAt'](_0x33dacf)['toString'](-0x1209 + -0x413 + 0x3 * 0x764))[
            'slice'
          ](-(-0x18b8 + -0x48 * 0x7c + 0x1 * 0x3b9a));
      }
      return decodeURIComponent(_0x3b4ccc);
    };
    ((_0x2c09['VEqTps'] = _0x5cd18c), (_0x2c09['tEugbL'] = {}), (_0x2c09['zvvMFP'] = !![]));
  }
  const _0x47bfa4 = _0x4ae429[-0x15c0 + 0x194a + 0x97 * -0x6],
    _0x29ca3 = _0x350fd0 + _0x47bfa4,
    _0x1fb03c = _0x2c09['tEugbL'][_0x29ca3];
  return (
    !_0x1fb03c
      ? ((_0x170b19 = _0x2c09['VEqTps'](_0x170b19)), (_0x2c09['tEugbL'][_0x29ca3] = _0x170b19))
      : (_0x170b19 = _0x1fb03c),
    _0x170b19
  );
}
function _0x3afc() {
  const _0x304593 = [
    'uM9HBwLUzW',
    'C3rYAw5NAwz5',
    'rhvYAhm',
    'zgvSzxrL',
    'tKfItw4',
    'CMvHzhK',
    'Cg9UC2vZ',
    'tg9JywWGu0rlia',
    'CMvHzhLszwPLyW',
    'AxbJ',
    'z2v0',
    'igHLBhbLCIb0Aq',
    'C3bSAxq',
    'DgLVBIbPCYbUBW',
    'rfjpuKO',
    'C2vUzeHHBMrZAa',
    'qvbqrefuqq',
    'ihrPBwvVDxqGyq',
    'CMfUzg9Tvvvjra',
    'seTmqw0',
    'qwDSAxqGquK',
    'CgXHDgzVCM0',
    'Cgf0Ag5HBwu',
    'CMvZB2X2zuXVyW',
    'ru5pru5u',
    'svbdigHLBhbLCG',
    'tgLbvxi',
    'quDmsvrFu0rlxW',
    'CgvUzgLUz1jLCq',
    'C3rKAw4',
    'EvrqDwW',
    'svbdihrVA2vUia',
    'sKfluvy',
    'C29Tzq',
    'igHLBhbLCIbUBW',
    'ywTL',
    'qxbWrgf0yq',
    'B2vxq0q',
    'x0rbvefFuefusa',
    'lIbjCYb0AguGza',
    'DgLVBIbJBg9Zzq',
    't3vIu2e',
    'uxvmB1u',
    'DwvZDhm',
    'BMzPCxC',
    'CMvQzwn0',
    'y2XVC2u',
    'C3rYAw5N',
    'DhjVEwvK',
    'qNnXrvu',
    'svbdihrPBwvVDq',
    'DgLVBIbYzxnLDa',
    'A2v5CW',
    'DgGG',
    'y29UzMLNugf0Aa',
    'svbdignVBMzPzW',
    'zgvMyxvSDa',
    'yNPrt24',
    'v0H3y0S',
    'igf0ia',
    'BNqGBwLZC2LUzW',
    'C2XPy2u',
    'CMv0CNLHyMXL',
    'DfbHDgG',
    'Dg9vChbLCKnHCW',
    'tgLICMfYEq',
    'x19LC01VzhvSzq',
    'AxrLzcb3AxrOia',
    'CgLWzq',
    'Dg9Rzw4',
    'z3b3tNG',
    'zxjYB3i',
    'x0HftfbfuG',
    'u3bJwvq',
    'y2fSBeXVy2fSuW',
    'rfn1AKi',
    'svbdx0rjuG',
    'zMLSDgvY',
    'DhjHBNnWB3j0',
    'Dg9tDhjPBMC',
    'zw5ZDxjLu3rHCG',
    'ufvu',
    'zw5KCg9PBNq',
    'ywXtzgTdB25MAq',
    'y29UzMLN',
    'Aw1LCG',
    'mJKYndy1nK1UufHAsG',
    'Bwf4u3rHCNrbDa',
    'quDmsvrFvvnfuG',
    'svbdigvYCM9Y',
    'rujUuK8',
    'AgfUzgXLrxjYBW',
    'DhjPBq',
    'zw52',
    'EhbJu2vYDMLJzq',
    'B2jQzwn0',
    'zurxBLC',
    'C3bHD24',
    'vKjbCuq',
    'DcbHDMfPBgfIBa',
    'Dg9mB3DLCKnHCW',
    'C29JA2v0',
    'rhrPAxq',
    'CMvHzezPBgvtEq',
    'ihjLDhvYBMvKia',
    'uwzsyxK',
    'y2XLyw51Ca',
    'C2vUza',
    'svbdigHHBMrZAa',
    'AgvSCgvYugf0Aa',
    'ntqXntCXmNDWDNv0Aq',
    'ig5VDcbHDMfPBa',
    'CM9Y',
    'EwvZ',
    'tgXdt3K',
    'nfbLtvnQDq',
    'Aw52ywXPzcbYzq',
    'BIbtDxbWB3j0',
    'zxHPC3rZu3LUyW',
    'z3j4BNy',
    'CMvKDwnL',
    'ywjSzq',
    'qLLqqvntx1HqqW',
    'igvYCM9Y',
    'DgLTzw91De1Z',
    'AgfUzgXLrgf0yq',
    'y29Kzq',
    'zgfYD2LU',
    'CMvXDwvZDa',
    'C2v0',
    'yMfZzty0',
    'z1bHDgG',
    'CgvUzgLUz1jLCW',
    'AgfUzgXLq2XVCW',
    'CMvHzhLszxnVBa',
    'CMvHzhLqCM9TAq',
    'ChvZAa',
    'zwn0Aw9U',
    'DgvZDa',
    'su1ItMW',
    'mtuYmtmYnZz1tvnoyKS',
    'DLfiv0i',
    'twnTq2y',
    'C3rKzxjY',
    'zgvMAw5LuhjVCa',
    'C3bVBNnL',
    'CMvZDwX0',
    'mJm5mZKWC0DIyK5n',
    'Aw5JBhvKzxm',
    'Dg9Wq2XPzw50',
    'nZDLtNDmrwi',
    'zxnRDg9WigfWCa',
    'mZKWodrjCuPqqwi',
    'qxbWBgLJyxrPBW',
    'ueTLAey',
    'zNjVBq',
    'y2XLyxi',
    'ufbbC2m',
    'EhbJ',
    'zxrJAa',
    'Ahr0CdOVl2XVyW',
    'BwLZC2LUzY4',
    'BgvUz3rO',
    'Cg9W',
    'C2rRlwLWyY5QCW',
    'AM9PBG',
    'DhLWzq',
    'BenSAwvUDa',
    'mJC3nJq4nwPvyu5XCG',
    'DgvK',
    'D3jPDgu',
    'BMv0',
    'veLoENi',
    'zgf0yq',
    'DxrMoa',
    'CMvZDgfYDa',
    'svbdignVBM5LyW',
    'CvPttLa',
    'Bwv0Ag9K',
    'revmrvrf',
    'y29UDgvUDc10Eq',
    'tMfTzq',
    'yNvMzMvY',
    'x1bbveG',
    'zwn0Aw9UCW',
    'zw5ZDxjLq29UzG',
    'DgLTzxi',
    'CgfYC2u',
    'zgvZDhjVEq',
    'ru9fvM8',
    'igzHAwXLzcb0BW',
    'zMPAvwi',
    'vKPjAuC',
    'y2HPBgq',
    'u2rRsxbJq29UBG',
    'ugvYC2LZDgvUDa',
    'Cgf0Aa',
    'Dhj1zq',
    'AgfUzhnOywTLva',
    'BwvZC2fNzq',
    'zw1WDhmGzxHOyq',
    'ihjLDhj5igf0Da',
    'Ag9TzwrPCG',
    'y3jLyxrLq29UBG',
    'C2v0rw5JB2rPBG',
    'DMfSDwvZ',
    'BwvVDxqGywz0zq',
    'igf2ywLSywjSzq',
    'sgvSCgvYigrLCW',
    'zcbIEsbJBgLLBG',
    'CMfUzg9TqNL0zq',
    'mte5mdq1n1PgDhzVCW',
    'ig9YihrVA2vUlG',
    'C3rHCNrZv2L0Aa',
    'C3rKB3v0',
    'C3rKzxjYoIa',
    'zw5K',
  ];
  _0x3afc = function () {
    return _0x304593;
  };
  return _0x3afc();
}
function createLocalClient(_0x51bf64) {
  const _0x357057 = _0x245481,
    _0x3a2c46 = (-0xe3f + -0x1 * 0x167b + 0x24ba, exports['createIpcF' + 'etch'])(_0x51bf64),
    _0x658483 = (-0x294 + -0x70d + 0x9a1 * 0x1, desktop_client_1['createDesk' + _0x357057(0x263)])({
      baseUrl: _0x357057(0x26e) + 'alhost',
      fetch: _0x3a2c46,
    });
  return {
    GET: (_0x43b914, _0x3ef884) => _0x658483['GET'](_0x43b914, _0x3ef884),
    POST: (_0x29c8fa, _0x4cbf38) => _0x658483['POST'](_0x29c8fa, _0x4cbf38),
    PUT: (_0x10cb0e, _0x3ea2d4) => _0x658483[_0x357057(0x21f)](_0x10cb0e, _0x3ea2d4),
    PATCH: (_0x9edfc5, _0x47c8c8) => _0x658483['PATCH'](_0x9edfc5, _0x47c8c8),
    DELETE: (_0x174e8c, _0x329798) => _0x658483[_0x357057(0x281)](_0x174e8c, _0x329798),
  };
}
exports['resolveLoc' + _0x245481(0x221) + _0x245481(0x251)] = resolveConfigPath;
