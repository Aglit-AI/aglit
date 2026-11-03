'use strict';
// Public pins constrain existing authenticated originals; they never grant access.
const brian=Object.freeze({host:'brian.tailnet.ts.net',user:'aglit',uid:501,hardwareUuid:'C006F342-8736-5BF1-8640-026996E0F51F',sshHostKeySha256:'SHA256:oxunESrYuKV1409wHJoeeYJ8QxfkW+pjlD/Ayct6Xu8',sourceRoot:'/Users/aglit/.aglit-ai/pipelines/public-api/builds/darwin-arm64-node127/reusable-v1/source',configurationRoot:'/Users/aglit/.aglit-ai/pipelines/',capsuleRoot:'/Users/aglit/.aglit-ai/pipelines/public-api/artifact-handoffs',node:'/Users/aglit/.local/bin/node'});
const mike=Object.freeze({host:'mike.tailnet.ts.net',user:'aglit',uid:501,hardwareUuid:'19DFE615-B38A-5E74-9673-5221EB227312',sshHostKeySha256:'SHA256:tm3Me50nxPbA6WoyitwIuZ1e1AQHxPKG2h8vOwJtOkw',sourceRoot:'/Users/aglit/.aglit-ai/pipelines/public-api/builds/darwin-arm64-node127/reusable-v1/source',configurationRoot:'/Users/aglit/.aglit-ai/pipelines/',capsuleRoot:'/Users/aglit/.aglit-ai/pipelines/public-api/artifact-handoffs',node:'/Users/aglit/.local/bin/node'});
// The flat Brian policy remains the backwards-compatible default.
module.exports=Object.freeze({...brian,builders:Object.freeze({mike})});
