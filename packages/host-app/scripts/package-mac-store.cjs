'use strict';
const producer=require('../../desktop-app/scripts/store-package-mac.cjs');
module.exports=producer;
if(require.main===module)producer.cli();
