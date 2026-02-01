find "/Applications/Aglit AI.app" -exec xattr -c {} + 2>/dev/null
xattr -l "/Applications/Aglit AI.app"
NODE_OPTIONS="--trace-uncaught --abort-on-uncaught-exception" ELECTRON_ENABLE_LOGGING=1 ELECTRON_ENABLE_STACK_DUMPING=1 ELECTRON_DEBUG=1 && open -a /Applications/Aglit\ AI.app --args --enable-logging --v=1
open ~/Library/Logs/@aglit-ai/desktop-app/main.log
