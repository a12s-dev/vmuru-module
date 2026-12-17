#!/system/bin/sh
# Vmuru Tuner - apply built-in defaults and saved WebUI profile immediately.
# Invoked by service.sh at boot, action.sh from KSU Manager, and KernelSU hot
# install (MODULE_HOT_RUN_SCRIPT) without requiring a reboot.
MODDIR=${0%/*}
[ "$MODDIR" = "$0" ] && MODDIR=.

setv() { [ -e "$1" ] && echo "$2" > "$1" 2>/dev/null; }

MALI=/sys/devices/platform/11500000.mali
VTH=/sys/module/vmuru_thermal/parameters

setv $VTH/enabled 1
setv $VTH/profile 1

setv $MALI/highspeed_clock 598000
setv $MALI/highspeed_load 75
setv $MALI/highspeed_delay 1
setv $MALI/polling_speed 16
setv $MALI/power/autosuspend_delay_ms 50

setv /sys/devices/system/cpu/cpufreq/policy0/schedutil/up_rate_limit_us 1500
setv /sys/devices/system/cpu/cpufreq/policy0/schedutil/down_rate_limit_us 6000
setv /sys/devices/system/cpu/cpufreq/policy4/schedutil/up_rate_limit_us 1500
setv /sys/devices/system/cpu/cpufreq/policy4/schedutil/down_rate_limit_us 6000

setv /sys/block/mmcblk0/queue/read_ahead_kb 128
setv /proc/sys/vm/swappiness 90
setv /proc/sys/net/ipv4/tcp_congestion_control bbr

# Source WebUI overrides last so user settings win over defaults.
if [ -f "$MODDIR/config.sh" ]; then
  . "$MODDIR/config.sh"
  echo "Vmuru Tuner: applied saved profile"
else
  echo "Vmuru Tuner: applied default profile"
fi
