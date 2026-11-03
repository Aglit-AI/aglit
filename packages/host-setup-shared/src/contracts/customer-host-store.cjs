'use strict';
// Publisher-owned destinations only. A configured listing is not publication proof.
const destinations=require('./customer-host-stores.json');
const stores=Object.freeze({mac:Object.freeze(destinations.mac),windows:Object.freeze(destinations.windows)});
function customerHostStore(platform){
  if(platform!=='mac'&&platform!=='windows')throw Error('Explicit Host store platform required');
  return stores[platform];
}
module.exports={customerHostStore};
