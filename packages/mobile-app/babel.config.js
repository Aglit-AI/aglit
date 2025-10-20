module.exports = function (api) {
  api.cache(true);

  return {
    presets: ['babel-preset-expo'],
    overrides: [
      {
        test: /node_modules[\/\\]expo[\/\\]node_modules[\/\\]react-native[\/\\].+\.js$/,
        plugins: [
          '@babel/plugin-syntax-flow',
          require('./babel.remove-flow-component'),
          '@babel/plugin-transform-flow-strip-types',
        ],
      },
      {
        test: /node_modules[\/\\]expo[\/\\]node_modules[\/\\]react-native[\/\\]index\.js$/,
        plugins: [
          [
            '@babel/plugin-syntax-typescript',
            {
              allowDeclareFields: true,
              disallowAmbiguousJSXLike: true,
            },
          ],
        ],
      },
    ],
  };
};
