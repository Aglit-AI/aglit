'use strict';
const producer=require('../../desktop-app/scripts/store-package-windows.cjs');
module.exports=producer;
if(require.main===module)producer.cli();
