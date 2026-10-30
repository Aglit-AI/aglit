'use strict';
// Publisher-owned destinations only. A configured listing is not publication proof.
const stores=Object.freeze({
  mac:Object.freeze({storeUrl:'https://apps.apple.com/app/id6826745396',available:false}),
  windows:Object.freeze({storeUrl:'https://apps.microsoft.com/detail/9NXF276M579P',available:false}),
});
function customerHostStore(platform){
  if(platform!=='mac'&&platform!=='windows')throw Error('Explicit Host store platform required');
  return stores[platform];
}
module.exports={customerHostStore};
