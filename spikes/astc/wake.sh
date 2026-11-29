#!/bin/zsh
# Wakes the A26 every 15 s for at most 30 min; logs the focus so a lock shows. Stops when the file stop-wake exists.
D=${0:a:h}
for i in {1..120}; do
  [[ -e $D/stop-wake ]] && exit 0
  adb -s R5CY32V0J9M shell input keyevent KEYCODE_WAKEUP
  echo "$(date +%T) $(adb -s R5CY32V0J9M shell dumpsys window | grep mCurrentFocus | head -1)" >> $D/wake.log
  sleep 15
done
