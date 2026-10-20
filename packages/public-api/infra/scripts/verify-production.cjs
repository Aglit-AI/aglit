'use strict';
if(process.argv.length!==2){process.stderr.write('Run deploy:verify-production without additional arguments.\n');process.exitCode=2;}
else require('./production-receipt.cjs').verifyProduction().catch(()=>{
  process.stderr.write('Public API production verification is unconfirmed. Preserve the exact source, publication receipt and original outcome; verification never republishes.\n');
  process.exitCode=1;
});
