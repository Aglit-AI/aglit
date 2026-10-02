#!/bin/zsh
echo PS
ps -p 85301 -o pid,etime,command 2>/dev/null || echo dead
echo LOG
tail -n 40 /tmp/brian-deploy.log
