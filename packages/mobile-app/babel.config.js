module.exports = function (api) {
  api.cache(true);
  return {
    presets: ['babel-preset-expo'],
    plugins: ['@babel/plugin-transform-flow-strip-types'],
    overrides: [
      {
        test: /node_modules[\/\\]expo[\/\\]node_modules[\/\\]react-native[\/\\]index\.js$/,
        plugins: ['@babel/plugin-syntax-typescript'],
      },
    ],
  };
};
