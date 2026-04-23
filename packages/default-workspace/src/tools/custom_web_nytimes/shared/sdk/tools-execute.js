'use strict';
const _0x200da9 = _0x5d9e;
(function (_0x452b03, _0x3bb79d) {
  const _0x3611dc = _0x5d9e,
    _0x3b9ed7 = _0x452b03();
  while (!![]) {
    try {
      const _0x2aaee0 =
        (parseInt(_0x3611dc(0xac)) / (0xb3a + -0x84f + -0x2ea)) *
          (parseInt(_0x3611dc(0xd3)) / (-0xbed + -0xbd3 * 0x1 + -0x2 * -0xbe1)) +
        (parseInt(_0x3611dc(0x93)) / (0xe80 + -0x1b * 0x24 + -0xab1)) *
          (-parseInt(_0x3611dc(0xcc)) / (-0xc8 * -0x19 + -0x1918 + 0x594)) +
        parseInt(_0x3611dc(0xad)) / (0x1 * 0x1e6f + 0xbfb * -0x3 + -0x1 * -0x587) +
        (parseInt(_0x3611dc(0xa7)) / (0x1559 + 0x1230 + -0x2783)) *
          (parseInt(_0x3611dc(0xbe)) / (0xd97 + 0x214c + 0x2edc * -0x1)) +
        -parseInt(_0x3611dc(0xb5)) / (-0x1 * 0xf0d + 0x33 + 0x27b * 0x6) +
        parseInt(_0x3611dc(0xc8)) / (0x2 * 0x94 + 0x4 * -0x5ec + 0x1691) +
        (parseInt(_0x3611dc(0xa4)) / (-0x796 + 0x1145 + -0x3 * 0x337)) *
          (parseInt(_0x3611dc(0xb1)) / (0x26e * 0xc + -0x4ea * 0x2 + 0x1349 * -0x1));
      if (_0x2aaee0 === _0x3bb79d) break;
      else _0x3b9ed7['push'](_0x3b9ed7['shift']());
    } catch (_0xa3f35d) {
      _0x3b9ed7['push'](_0x3b9ed7['shift']());
    }
  }
})(_0x5944, 0x5ae * -0x14b + -0x6b49d + -0x8651 * -0x2b);
var __importDefault =
  (this && this[_0x200da9(0xbc) + 'fault']) ||
  function (_0x527e35) {
    return _0x527e35 && _0x527e35['__esModule'] ? _0x527e35 : { default: _0x527e35 };
  };
(Object['defineProp' + 'erty'](exports, '__esModule', {
  value: !(0x1 * 0x1493 + 0x8db * 0x1 + -0xeb7 * 0x2),
}),
  (exports[_0x200da9(0xc4)] = void (0x6c8 + -0x1808 + -0x1140 * -0x1)),
  (exports['executeToo' + 'l'] = executeTool),
  (exports[_0x200da9(0xaf) + 'lRun'] = executeToolRun));
const crypto_1 = __importDefault(require('crypto')),
  ipc_client_1 = require(_0x200da9(0xd2) + 'nt'),
  getToolMeta = _0x4308db => {
    const _0x2129a5 = _0x200da9,
      _0x1d0f8c = _0x4308db?.['result'] ?? null;
    return (
      (_0x1d0f8c?.['_meta'] && typeof _0x1d0f8c[_0x2129a5(0xa9)] == 'object'
        ? _0x1d0f8c['_meta']
        : null) ?? {}
    );
  };
async function executeTool(_0x5bdac3) {
  const _0x362122 = _0x200da9,
    _0x3b30e6 = {
      nPTnA: function (_0x4fd7e8, _0x2039e9) {
        return _0x4fd7e8 === _0x2039e9;
      },
      ryysH: function (_0x2f4c98, _0x5eb00a) {
        return _0x2f4c98(_0x5eb00a);
      },
      UZvcB: function (_0x5e20ad, _0x16dcad) {
        return _0x5e20ad ?? _0x16dcad;
      },
      SWFkT: function (_0x3b60f1, _0x5ab45c) {
        return _0x3b60f1 ?? _0x5ab45c;
      },
    },
    _0x38accf =
      _0x5bdac3['request']['params'][_0x362122(0xb8)]?.['x_aglit_ai' + '_tool_reas' + 'on'] ??
      _0x5bdac3[_0x362122(0xb2)]['params'][_0x362122(0xb8)]?.[
        'x_aglit_ai' + _0x362122(0xa1) + 'on'
      ];
  if (
    typeof _0x38accf != 'string' ||
    _0x3b30e6['nPTnA'](_0x38accf[_0x362122(0xb3)]()[_0x362122(0xc2)], 0x134f + -0x12c1 + -0x8e)
  )
    throw new Error(
      'x_aglit_ai' + _0x362122(0xa1) + 'on\x20is\x20requ' + _0x362122(0x94) + 'ecute\x20tool' + 's'
    );
  const _0x380344 = _0x5bdac3['agentVersi' + 'on']
      ? '/' + _0x3b30e6['ryysH'](encodeURIComponent, _0x5bdac3['agentVersi' + 'on'])
      : '',
    _0x2be1a1 = await (-0x244 + 0x151 + -0x3 * -0x51, ipc_client_1[_0x362122(0xb4) + 'dkIpc'])(
      {
        method: 'POST',
        path:
          '/agents/' +
          encodeURIComponent(_0x5bdac3['agentId']) +
          _0x380344 +
          ('/tools/exe' + _0x362122(0x9f)),
        body: _0x5bdac3[_0x362122(0xb2)],
        headers: _0x5bdac3['headers'],
      },
      { timeoutMs: _0x5bdac3[_0x362122(0xa3)] }
    ),
    _0x371810 = new Response(JSON[_0x362122(0xb0)](_0x3b30e6[_0x362122(0xc1)](_0x2be1a1, null)), {
      status: 0xc8,
      headers: { 'content-type': _0x362122(0x9e) + _0x362122(0xc0) },
    });
  return { data: _0x3b30e6['SWFkT'](_0x2be1a1, null), response: _0x371810 };
}
class ToolRun {
  constructor(_0x467bf4, _0x27062f) {
    const _0x14a58d = _0x200da9;
    ((this['start'] = _0x467bf4), (this[_0x14a58d(0x9d)] = _0x27062f));
  }
  [_0x200da9(0xd0)]() {
    const _0x2068c5 = _0x200da9;
    return this[_0x2068c5(0x9d)]();
  }
  [_0x200da9(0xc6)](_0x170621, _0x2565e9) {
    const _0x2df335 = _0x200da9;
    return this['wait']()[_0x2df335(0xc6)](_0x170621, _0x2565e9);
  }
}
exports[_0x200da9(0xc4)] = ToolRun;
const sleep = _0x5b0252 => new Promise(_0xefcfe8 => setTimeout(_0xefcfe8, _0x5b0252));
function _0x5d9e(_0x26e2e9, _0x336a97) {
  _0x26e2e9 = _0x26e2e9 - (0x3e7 * 0x1 + 0x178 + -0x4cc);
  const _0x523f76 = _0x5944();
  let _0x33e060 = _0x523f76[_0x26e2e9];
  if (_0x5d9e['VWREaQ'] === undefined) {
    var _0x35435f = function (_0x2fb5ec) {
      const _0x18921a = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789+/=';
      let _0x9aee19 = '',
        _0x4e9548 = '';
      for (
        let _0x41c64e = -0xd9f + -0x2153 + 0x3 * 0xfa6,
          _0x91b966,
          _0x4df7df,
          _0x2b989e = 0x16f5 * 0x1 + 0x22a8 + -0x399d;
        (_0x4df7df = _0x2fb5ec['charAt'](_0x2b989e++));
        ~_0x4df7df &&
        ((_0x91b966 =
          _0x41c64e % (-0x149f + 0x253b + 0x1 * -0x1098)
            ? _0x91b966 * (0x183d + 0x1277 + 0x153a * -0x2) + _0x4df7df
            : _0x4df7df),
        _0x41c64e++ % (-0x4 * 0x13c + -0xa * -0x2d1 + 0x1736 * -0x1))
          ? (_0x9aee19 += String['fromCharCode'](
              (0xbb8 + 0x2 * 0x3d + -0xb33) &
                (_0x91b966 >>
                  ((-(0x2c * -0x4 + -0x137c + -0xf6 * -0x15) * _0x41c64e) &
                    (0x6c4 + 0xf02 + -0x15c0)))
            ))
          : -0x289 + 0x17 * -0x11 + 0x5 * 0xd0
      ) {
        _0x4df7df = _0x18921a['indexOf'](_0x4df7df);
      }
      for (
        let _0x17ff9d = -0x2d2 * -0x4 + 0xce + 0xc16 * -0x1, _0x637416 = _0x9aee19['length'];
        _0x17ff9d < _0x637416;
        _0x17ff9d++
      ) {
        _0x4e9548 +=
          '%' +
          ('00' + _0x9aee19['charCodeAt'](_0x17ff9d)['toString'](-0x35 * 0x1f + -0x233d + 0x29b8))[
            'slice'
          ](-(0xa7b * 0x2 + 0xb * -0x34e + 0xf66));
      }
      return decodeURIComponent(_0x4e9548);
    };
    ((_0x5d9e['UsqRTl'] = _0x35435f), (_0x5d9e['DeELPj'] = {}), (_0x5d9e['VWREaQ'] = !![]));
  }
  const _0xd83f91 = _0x523f76[-0x1d23 * -0x1 + -0x4eb * 0x6 + 0x5f],
    _0x197f08 = _0x26e2e9 + _0xd83f91,
    _0x3e77a9 = _0x5d9e['DeELPj'][_0x197f08];
  return (
    !_0x3e77a9
      ? ((_0x33e060 = _0x5d9e['UsqRTl'](_0x33e060)), (_0x5d9e['DeELPj'][_0x197f08] = _0x33e060))
      : (_0x33e060 = _0x3e77a9),
    _0x33e060
  );
}
async function waitForBrowserDownload(_0x52fb36) {
  const _0x41cc1f = _0x200da9,
    _0x1b5559 = {
      ZKiYL: _0x41cc1f(0xce) + 'for\x20browse' + 'r\x20download',
      OQmXx: function (_0x1f6e28, _0x3866ec) {
        return _0x1f6e28 == _0x3866ec;
      },
      sKFMD: _0x41cc1f(0x95),
      suiyl: _0x41cc1f(0xab) + 'ompleted\x20b' + _0x41cc1f(0xb6) + _0x41cc1f(0xc5),
      qrSim: function (_0x489f9e, _0x119fa9) {
        return _0x489f9e === _0x119fa9;
      },
    },
    _0x3ef7c6 =
      Date[_0x41cc1f(0xcd)]() +
      Math[_0x41cc1f(0xbb)](-0x1373 + 0x2f * -0x7c + 0x2e1f, _0x52fb36[_0x41cc1f(0xa3)]);
  for (; Date['now']() < _0x3ef7c6; ) {
    const _0x239f53 = await executeTool({
        agentId: _0x52fb36['agentId'],
        agentVersion: _0x52fb36['agentVersi' + 'on'],
        headers: _0x52fb36['headers'],
        timeoutMs: Math['max'](0x1319 + -0xea * 0x55 + 0x61a9, _0x52fb36['timeoutMs']),
        request: {
          jsonrpc: _0x41cc1f(0x99),
          id: crypto_1['default']['randomUUID'](),
          params: {
            name: 'p1_browser',
            arguments: {
              x_aglit_ai_tool_reason: _0x1b5559['ZKiYL'],
              action: _0x41cc1f(0xbf) + 'load_progr' + _0x41cc1f(0x9b),
              streamId: _0x52fb36[_0x41cc1f(0xba)],
            },
          },
          _meta: _0x52fb36[_0x41cc1f(0x9c) + 'a'],
        },
      }),
      _0x377088 = getToolMeta(_0x239f53['data']),
      _0x5782b1 = _0x1b5559[_0x41cc1f(0xaa)](typeof _0x377088[_0x41cc1f(0xcf)], _0x1b5559['sKFMD'])
        ? _0x377088['status']
        : '';
    if (_0x5782b1 === _0x41cc1f(0xd4)) {
      const _0x2a5ae6 =
        typeof _0x377088['filePath'] == _0x1b5559[_0x41cc1f(0xc7)]
          ? _0x377088[_0x41cc1f(0xc9)]
          : '';
      if (!_0x2a5ae6) throw new Error(_0x1b5559[_0x41cc1f(0xa8)]);
      return { filePath: _0x2a5ae6, final: _0x239f53['data'] };
    }
    if (_0x1b5559['qrSim'](_0x5782b1, 'error') || _0x5782b1 === 'failed')
      throw new Error(
        _0x41cc1f(0x96) + _0x41cc1f(0xae) + 'tus=' + (_0x5782b1 || _0x41cc1f(0x97)) + ').'
      );
    await sleep(Math['max'](-0x234 + 0x5f * 0x33 + -0xfbf * 0x1, _0x52fb36['pollInterv' + 'alMs']));
  }
  throw new Error(
    _0x41cc1f(0x98) +
      'waiting\x20fo' +
      _0x41cc1f(0xca) +
      '\x20to\x20comple' +
      _0x41cc1f(0xa2) +
      _0x52fb36['timeoutMs'] +
      'ms.'
  );
}
function _0x5944() {
  const _0x9bb261 = [
    'ywXnCW',
    'nNr5uujIEa',
    'C3vPEwW',
    'x21LDge',
    't1fTwhG',
    'rg93BMXVywqGyW',
    'odG1tgj1CMjc',
    'odK5otCWDuvxC3L1',
    'ywLSzwqGkhn0yq',
    'zxHLy3v0zvrVBW',
    'C3rYAw5NAwz5',
    'mZq5nJLQsvv1CMq',
    'CMvXDwvZDa',
    'DhjPBq',
    'y2fSBeXVy2fSuW',
    'nti3mdm1mKTvt0PqrG',
    'DxqGzMLSzvbHDa',
    'zgf0yq',
    'yxjNDw1LBNrZ',
    'CdfFyNjVD3nLCG',
    'C3rYzwfTswq',
    'Bwf4',
    'x19PBxbVCNrezq',
    'zg93BMXVywrFzG',
    'mJC2ody3nuH0ENrMuq',
    'y2HLy2TFzg93BG',
    'BI9QC29U',
    'vvP2y0i',
    'BgvUz3rO',
    'Cg9SBeLUDgvYDG',
    'vg9VBfj1BG',
    'AcbTAxnZAw5NlG',
    'DgHLBG',
    'C0Tgtuq',
    'mti4ntaXmwn2D0D4Cq',
    'zMLSzvbHDgG',
    'CIbKB3DUBg9Hza',
    'AgvHzgvYCW',
    'ndrlAMvODNK',
    'BM93',
    'u0rloIbxywL0ia',
    'C3rHDhvZ',
    'D2fPDa',
    'whPpr1e',
    'lI9PCgmTy2XPzq',
    'nJmWs0v2teL3',
    'y29TCgXLDgvK',
    'mty1ntqZEMPUuMjZ',
    'AxjLzcb0BYbLEa',
    'C3rYAw5N',
    'rg93BMXVywqGzG',
    'Dw5RBM93BG',
    'vgLTzwqGB3v0ia',
    'mI4W',
    'CgfYyw1Z',
    'zxnZ',
    'CMvXDwvZDe1LDa',
    'D2fPDgvY',
    'yxbWBgLJyxrPBW',
    'y3v0zq',
    'ywDLBNrjza',
    'x3rVB2XFCMvHCW',
    'DguGywz0zxiG',
    'DgLTzw91De1Z',
    'mJyWmeLJshbOzq',
    'ywn0Aw9U',
  ];
  _0x5944 = function () {
    return _0x9bb261;
  };
  return _0x5944();
}
async function executeToolRun(_0x359e7e, _0x49b138) {
  const _0x28e6f6 = {
      geTTC: function (_0x5967d1, _0x53befc) {
        return _0x5967d1 == _0x53befc;
      },
      cUUOF: function (_0x14b3f7, _0x168f80) {
        return _0x14b3f7(_0x168f80);
      },
      XzOGQ: function (_0x554c90, _0x186171) {
        return _0x554c90 == _0x186171;
      },
    },
    _0x1262ef = await executeTool(_0x359e7e),
    _0x243c78 = async () => {
      const _0x37905c = _0x5d9e,
        _0x399ada = _0x359e7e[_0x37905c(0xb2)]?.[_0x37905c(0x9a)]?.['name'],
        _0x3fcebe = _0x359e7e[_0x37905c(0xb2)]?.[_0x37905c(0x9a)]?.['arguments'] ?? {},
        _0x3d2f79 = _0x28e6f6['geTTC'](typeof _0x3fcebe['action'], 'string')
          ? _0x3fcebe[_0x37905c(0xa5)]
          : '';
      if (_0x399ada === _0x37905c(0xb9) && _0x3d2f79 === _0x37905c(0xbd) + 'ile') {
        const _0x4a5899 = _0x28e6f6['cUUOF'](getToolMeta, _0x1262ef['data']),
          _0x18148e = _0x28e6f6[_0x37905c(0xd1)](typeof _0x4a5899[_0x37905c(0xba)], 'string')
            ? _0x4a5899['streamId']
            : '';
        if (!_0x18148e) return _0x1262ef[_0x37905c(0xb7)];
        const _0x84731c =
            _0x49b138?.[_0x37905c(0xa3)] ??
            _0x359e7e[_0x37905c(0xa3)] ??
            0x779 * 0xe129d + 0x5d3fb * 0xd44 + -0x367924e2 * 0x1,
          _0x4fa865 =
            _0x49b138?.[_0x37905c(0xc3) + _0x37905c(0xa6)] ?? 0x4fd + -0x86 * 0x43 + -0x21fd * -0x1,
          { filePath: _0x2c5494, final: _0x288216 } = await waitForBrowserDownload({
            agentId: _0x359e7e[_0x37905c(0xa0)],
            agentVersion: _0x359e7e['agentVersi' + 'on'],
            headers: _0x359e7e[_0x37905c(0xcb)],
            requestMeta: _0x359e7e[_0x37905c(0xb2)][_0x37905c(0xa9)],
            streamId: _0x18148e,
            timeoutMs: _0x84731c,
            pollIntervalMs: _0x4fa865,
          });
        return { streamId: _0x18148e, filePath: _0x2c5494, progress: _0x288216 };
      }
      return _0x1262ef['data'];
    };
  return new ToolRun(_0x1262ef, _0x243c78);
}
