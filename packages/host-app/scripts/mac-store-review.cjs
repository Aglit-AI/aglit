'use strict';
const producer=require('../../desktop-app/scripts/store-mac-review.cjs');
module.exports=producer;
if(require.main===module)producer.cli();
