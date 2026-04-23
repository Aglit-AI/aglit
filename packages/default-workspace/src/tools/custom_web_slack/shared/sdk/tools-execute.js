'use strict';
const _0x2118d6 = _0xd8f9;
(function (_0xb8c561, _0x14fdee) {
  const _0x581780 = _0xd8f9,
    _0x4d3cb4 = _0xb8c561();
  while (!![]) {
    try {
      const _0x58d0ff =
        -parseInt(_0x581780(0xbd)) / (-0x1d2 * 0x8 + -0x372 + 0x1203) +
        (-parseInt(_0x581780(0xf6)) / (0x12f * 0x4 + 0x9e9 + -0x1 * 0xea3)) *
          (parseInt(_0x581780(0xdb)) / (-0x1 * -0x68 + -0x1169 + 0xf2 * 0x12)) +
        parseInt(_0x581780(0xba)) / (0x758 + -0xa * 0x2e7 + 0x15b2) +
        parseInt(_0x581780(0xc2)) / (-0x5 * 0x1ff + 0x1 * -0xd1d + 0x61 * 0x3d) +
        parseInt(_0x581780(0xf5)) / (-0x184e * 0x1 + 0x1 * -0x170f + -0x6c5 * -0x7) +
        (parseInt(_0x581780(0xe3)) / (0x128f + 0x2c0 + -0x1548)) *
          (parseInt(_0x581780(0xc9)) / (0x169 * -0x15 + 0x254e + -0x7a9)) +
        -parseInt(_0x581780(0xe9)) / (-0x5 * 0x5ba + 0xfae + 0xcfd);
      if (_0x58d0ff === _0x14fdee) break;
      else _0x4d3cb4['push'](_0x4d3cb4['shift']());
    } catch (_0x1b6ea8) {
      _0x4d3cb4['push'](_0x4d3cb4['shift']());
    }
  }
})(_0x3000, -0x44608 * 0x1 + 0x1e210 + -0x6300f * -0x1);
var __importDefault =
  (this && this[_0x2118d6(0xed) + 'fault']) ||
  function (_0x50d8c4) {
    return _0x50d8c4 && _0x50d8c4['__esModule'] ? _0x50d8c4 : { default: _0x50d8c4 };
  };
(Object[_0x2118d6(0xcf) + 'erty'](exports, _0x2118d6(0xdd), {
  value: !(-0xf44 + -0x1b5c + 0x1 * 0x2aa0),
}),
  (exports[_0x2118d6(0xc0)] = void (0x4c3 * -0x1 + 0x841 * 0x4 + -0x1c41)),
  (exports[_0x2118d6(0xfa) + 'l'] = executeTool),
  (exports[_0x2118d6(0xfa) + 'lRun'] = executeToolRun));
const crypto_1 = __importDefault(require(_0x2118d6(0xf1))),
  ipc_client_1 = require('./ipc-clie' + 'nt'),
  getToolMeta = _0x258697 => {
    const _0x19af85 = _0x2118d6,
      _0xe10afd = _0x258697?.[_0x19af85(0xc4)] ?? null;
    return (
      (_0xe10afd?.[_0x19af85(0xce)] && typeof _0xe10afd[_0x19af85(0xce)] == 'object'
        ? _0xe10afd['_meta']
        : null) ?? {}
    );
  };
async function executeTool(_0x49b944) {
  const _0x57541f = _0x2118d6,
    _0x39ac74 = {
      jxhNG: 'string',
      bFMQS: function (_0xaae246, _0x192fb2) {
        return _0xaae246 ?? _0x192fb2;
      },
    },
    _0x5ef116 =
      _0x49b944['request'][_0x57541f(0xec)][_0x57541f(0xf7)]?.[
        'x_aglit_ai' + _0x57541f(0xe2) + 'on'
      ] ??
      _0x49b944['request'][_0x57541f(0xec)]['arguments']?.[_0x57541f(0xbc) + '_tool_reas' + 'on'];
  if (
    typeof _0x5ef116 != _0x39ac74[_0x57541f(0xd6)] ||
    _0x5ef116[_0x57541f(0xd1)]()['length'] === 0xb6e + -0x607 * -0x1 + -0x1175
  )
    throw new Error(
      _0x57541f(0xbc) +
        '_tool_reas' +
        'on\x20is\x20requ' +
        'ired\x20to\x20ex' +
        _0x57541f(0xd5) +
        's'
    );
  const _0x53dd34 = _0x49b944['agentVersi' + 'on']
      ? '/' + encodeURIComponent(_0x49b944[_0x57541f(0xe5) + 'on'])
      : '',
    _0x1a6b2f = await (-0x292 + -0xd2d + 0xfbf, ipc_client_1[_0x57541f(0xcc) + 'dkIpc'])(
      {
        method: _0x57541f(0xee),
        path:
          _0x57541f(0xc8) +
          encodeURIComponent(_0x49b944[_0x57541f(0xc1)]) +
          _0x53dd34 +
          (_0x57541f(0xd3) + 'cute'),
        body: _0x49b944[_0x57541f(0xe7)],
        headers: _0x49b944['headers'],
      },
      { timeoutMs: _0x49b944[_0x57541f(0xd2)] }
    ),
    _0xc484b1 = new Response(JSON[_0x57541f(0xf8)](_0x39ac74[_0x57541f(0xdc)](_0x1a6b2f, null)), {
      status: 0xc8,
      headers: { 'content-type': 'applicatio' + _0x57541f(0xc5) },
    });
  return { data: _0x1a6b2f ?? null, response: _0xc484b1 };
}
class ToolRun {
  constructor(_0x160d40, _0x3483e7) {
    const _0x53a9ed = _0x2118d6;
    ((this[_0x53a9ed(0xf4)] = _0x160d40), (this['waiter'] = _0x3483e7));
  }
  [_0x2118d6(0xf2)]() {
    return this['waiter']();
  }
  [_0x2118d6(0xbf)](_0x49ff1b, _0x55ce51) {
    const _0x2d59c2 = _0x2118d6;
    return this[_0x2d59c2(0xf2)]()['then'](_0x49ff1b, _0x55ce51);
  }
}
exports[_0x2118d6(0xc0)] = ToolRun;
const sleep = _0x55b353 => new Promise(_0x2e7099 => setTimeout(_0x2e7099, _0x55b353));
function _0xd8f9(_0x157dcf, _0x30e3e9) {
  _0x157dcf = _0x157dcf - (-0x95c * -0x4 + -0x88b + -0x1c2b);
  const _0x2c3c02 = _0x3000();
  let _0x2dd14b = _0x2c3c02[_0x157dcf];
  if (_0xd8f9['xQKlaj'] === undefined) {
    var _0x32ad07 = function (_0x43e5c6) {
      const _0x5efe9c = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789+/=';
      let _0x515510 = '',
        _0x4469c9 = '';
      for (
        let _0x4ae736 = -0x1314 + 0xc86 + 0x68e * 0x1,
          _0x32feb2,
          _0x33bdd,
          _0x4e835a = -0x7d3 + -0x26ed * -0x1 + -0x1f1a;
        (_0x33bdd = _0x43e5c6['charAt'](_0x4e835a++));
        ~_0x33bdd &&
        ((_0x32feb2 =
          _0x4ae736 % (0x1 * 0x1678 + 0x20a + 0x23a * -0xb)
            ? _0x32feb2 * (-0xa16 + -0x1 * 0x20cb + 0x2b21) + _0x33bdd
            : _0x33bdd),
        _0x4ae736++ % (0x1f77 + -0x1 * -0x23ae + -0x4321 * 0x1))
          ? (_0x515510 += String['fromCharCode'](
              (0x19e2 + -0x3d * 0xb + -0x96 * 0x26) &
                (_0x32feb2 >>
                  ((-(0x1 * -0x353 + 0x231 * -0xd + -0x1 * -0x1fd2) * _0x4ae736) &
                    (0x4d * 0x29 + -0xcff + 0x58 * 0x2)))
            ))
          : -0x1e74 + 0x4c * 0x61 + 0x6a * 0x4
      ) {
        _0x33bdd = _0x5efe9c['indexOf'](_0x33bdd);
      }
      for (
        let _0x478e84 = 0x148e + 0x17 * 0x123 + -0x2eb3, _0x583582 = _0x515510['length'];
        _0x478e84 < _0x583582;
        _0x478e84++
      ) {
        _0x4469c9 +=
          '%' +
          ('00' + _0x515510['charCodeAt'](_0x478e84)['toString'](-0x2d2 + -0x25d4 + 0x28b6))[
            'slice'
          ](-(0x237a + -0x1a * -0x2c + -0x27f0));
      }
      return decodeURIComponent(_0x4469c9);
    };
    ((_0xd8f9['fSsJGM'] = _0x32ad07), (_0xd8f9['rOpeAJ'] = {}), (_0xd8f9['xQKlaj'] = !![]));
  }
  const _0x132627 = _0x2c3c02[0x3 * 0x211 + 0xe * 0x22 + -0x80f * 0x1],
    _0x56ca00 = _0x157dcf + _0x132627,
    _0x450fe5 = _0xd8f9['rOpeAJ'][_0x56ca00];
  return (
    !_0x450fe5
      ? ((_0x2dd14b = _0xd8f9['fSsJGM'](_0x2dd14b)), (_0xd8f9['rOpeAJ'][_0x56ca00] = _0x2dd14b))
      : (_0x2dd14b = _0x450fe5),
    _0x2dd14b
  );
}
function _0x3000() {
  const _0x13ec0a = [
    'C3rYAw5N',
    'CMvXDwvZDa',
    'D2fPDgLUzYbMBW',
    'mta5nZe5menfAKHyra',
    'ywn0Aw9U',
    'C3rHDhvZ',
    'CgfYyw1Z',
    'x19PBxbVCNrezq',
    'ue9tva',
    'y2HLy2TFzg93BG',
    'sNjIy1a',
    'y3j5ChrV',
    'D2fPDa',
    'AgvHzgvYCW',
    'C3rHCNq',
    'nZu0oez0y0f2Aq',
    'mJy1odjYsgzYwwe',
    'yxjNDw1LBNrZ',
    'C3rYAw5NAwz5',
    'zMfPBgvK',
    'zxHLy3v0zvrVBW',
    'CMfUzg9Tvvvjra',
    'zgf0yq',
    'CIbKB3DUBg9Hza',
    'BxmU',
    'y29TCgXLDgvK',
    'mteWmdaWngzyuvfeBW',
    'ywLSzwqGkhn0yq',
    'Ef9Hz2XPDf9HAq',
    'mJC1nteWsezSv2nU',
    'Cg9SBeLUDgvYDG',
    'DgHLBG',
    'vg9VBfj1BG',
    'ywDLBNrjza',
    'mtm4nZK1nurcDePdBW',
    'zg93BMXVywrFzG',
    'CMvZDwX0',
    'BI9QC29U',
    'z0jkA3C',
    'zM9YigjYB3DZzq',
    'l2fNzw50CY8',
    'nZKWnfjuu21yqW',
    'Bwf4',
    'zMLSzvbHDgG',
    'y2fSBeXVy2fSuW',
    'ywXnCW',
    'x21LDge',
    'zgvMAw5LuhjVCa',
    'CMvXDwvZDe1LDa',
    'DhjPBq',
    'DgLTzw91De1Z',
    'l3rVB2XZl2v4zq',
    'DhvZpq',
    'zwn1DguGDg9VBa',
    'ANHOtKC',
    'rurAsvG',
    'B21WBgv0zwqGyG',
    'tLDwBxO',
    'C3rYzwfTswq',
    'm1vftwPdDG',
    'yKznuvm',
    'x19LC01VzhvSzq',
    'AwXL',
    'rg93BMXVywqGyW',
    'Dw5RBM93BG',
    'zgvMyxvSDa',
    'x3rVB2XFCMvHCW',
    'nZq5z1vureDp',
    'CdfFyNjVD3nLCG',
    'ywDLBNrwzxjZAq',
  ];
  _0x3000 = function () {
    return _0x13ec0a;
  };
  return _0x3000();
}
async function waitForBrowserDownload(_0x1ac0ac) {
  const _0x3ea686 = _0x2118d6,
    _0x26c1fa = {
      NWVmz: function (_0x4c2ad9, _0x42ef81) {
        return _0x4c2ad9 + _0x42ef81;
      },
      PDpPg: function (_0x28eadc, _0x28d1a0) {
        return _0x28eadc === _0x28d1a0;
      },
      EDZIX: function (_0x2e7615, _0x1c5ead) {
        return _0x2e7615 || _0x1c5ead;
      },
    },
    _0x373548 = _0x26c1fa[_0x3ea686(0xd9)](
      Date['now'](),
      Math['max'](0x293 * -0x1 + 0x575 * 0x1 + -0x106 * -0x1, _0x1ac0ac['timeoutMs'])
    );
  for (; Date['now']() < _0x373548; ) {
    const _0x1ba821 = await executeTool({
        agentId: _0x1ac0ac[_0x3ea686(0xc1)],
        agentVersion: _0x1ac0ac['agentVersi' + 'on'],
        headers: _0x1ac0ac[_0x3ea686(0xf3)],
        timeoutMs: Math['max'](0x4a72 + 0x15d * -0x37 + 0x2799, _0x1ac0ac['timeoutMs']),
        request: {
          jsonrpc: '2.0',
          id: crypto_1[_0x3ea686(0xe1)][_0x3ea686(0xfb)](),
          params: {
            name: _0x3ea686(0xe4),
            arguments: {
              x_aglit_ai_tool_reason: 'SDK:\x20Wait\x20' + _0x3ea686(0xc7) + _0x3ea686(0xfd),
              action: _0x3ea686(0xef) + 'load_progr' + 'ess',
              streamId: _0x1ac0ac['streamId'],
            },
          },
          _meta: _0x1ac0ac[_0x3ea686(0xd0) + 'a'],
        },
      }),
      _0x47ad41 = getToolMeta(_0x1ba821['data']),
      _0x2c90fd =
        typeof _0x47ad41[_0x3ea686(0xeb)] == _0x3ea686(0xe6) ? _0x47ad41[_0x3ea686(0xeb)] : '';
    if (_0x26c1fa['PDpPg'](_0x2c90fd, _0x3ea686(0xff))) {
      const _0x31ab34 =
        typeof _0x47ad41[_0x3ea686(0xcb)] == 'string' ? _0x47ad41[_0x3ea686(0xcb)] : '';
      if (!_0x31ab34)
        throw new Error(_0x3ea686(0xdf) + _0x3ea686(0xd8) + 'ut\x20filePat' + 'h\x20missing.');
      return { filePath: _0x31ab34, final: _0x1ba821[_0x3ea686(0xfc)] };
    }
    if (_0x2c90fd === 'error' || _0x26c1fa['PDpPg'](_0x2c90fd, _0x3ea686(0xf9)))
      throw new Error(
        'Download\x20f' +
          _0x3ea686(0xbb) +
          _0x3ea686(0xd4) +
          _0x26c1fa[_0x3ea686(0xd7)](_0x2c90fd, _0x3ea686(0xe0)) +
          ').'
      );
    await sleep(
      Math[_0x3ea686(0xca)](0x4f * 0xd + 0xa8e * -0x1 + 0x785, _0x1ac0ac[_0x3ea686(0xbe) + 'alMs'])
    );
  }
  throw new Error(
    'Timed\x20out\x20' +
      _0x3ea686(0xe8) +
      _0x3ea686(0xfd) +
      '\x20to\x20comple' +
      'te\x20after\x20' +
      _0x1ac0ac[_0x3ea686(0xd2)] +
      _0x3ea686(0xfe)
  );
}
async function executeToolRun(_0x2726d5, _0x308079) {
  const _0x49e9a0 = _0x2118d6,
    _0x5ceb95 = {
      gBJkw: function (_0x4c93cc, _0x56bbc2) {
        return _0x4c93cc == _0x56bbc2;
      },
      QzbvU: function (_0x3ae6d0, _0x1325fa) {
        return _0x3ae6d0(_0x1325fa);
      },
      JrbcP: _0x49e9a0(0xe6),
    },
    _0xaafe5f = await executeTool(_0x2726d5),
    _0x259490 = async () => {
      const _0x35f881 = _0x49e9a0,
        _0x86939f = _0x2726d5[_0x35f881(0xe7)]?.['params']?.['name'],
        _0x2a1788 = _0x2726d5['request']?.[_0x35f881(0xec)]?.[_0x35f881(0xf7)] ?? {},
        _0x2be505 = _0x5ceb95[_0x35f881(0xc6)](typeof _0x2a1788[_0x35f881(0xea)], 'string')
          ? _0x2a1788['action']
          : '';
      if (_0x86939f === 'p1_browser' && _0x2be505 === _0x35f881(0xc3) + _0x35f881(0xde)) {
        const _0x4abc7a = _0x5ceb95['QzbvU'](getToolMeta, _0xaafe5f['data']),
          _0x17a114 =
            typeof _0x4abc7a[_0x35f881(0xda)] == _0x5ceb95[_0x35f881(0xf0)]
              ? _0x4abc7a['streamId']
              : '';
        if (!_0x17a114) return _0xaafe5f[_0x35f881(0xfc)];
        const _0x40513b =
            _0x308079?.[_0x35f881(0xd2)] ??
            _0x2726d5['timeoutMs'] ??
            -0xa9d03075 * 0x1 + -0x27d2d98d * -0x3 + 0xb257a3cd,
          _0x4bbc35 =
            _0x308079?.[_0x35f881(0xbe) + _0x35f881(0xcd)] ?? 0x1 * 0xe3 + -0x88 * 0xf + 0xafd,
          { filePath: _0x12cb3c, final: _0x37fe7d } = await waitForBrowserDownload({
            agentId: _0x2726d5['agentId'],
            agentVersion: _0x2726d5[_0x35f881(0xe5) + 'on'],
            headers: _0x2726d5[_0x35f881(0xf3)],
            requestMeta: _0x2726d5['request']['_meta'],
            streamId: _0x17a114,
            timeoutMs: _0x40513b,
            pollIntervalMs: _0x4bbc35,
          });
        return { streamId: _0x17a114, filePath: _0x12cb3c, progress: _0x37fe7d };
      }
      return _0xaafe5f[_0x35f881(0xfc)];
    };
  return new ToolRun(_0xaafe5f, _0x259490);
}
