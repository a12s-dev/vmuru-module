#!/system/bin/sh
# Vmuru Tuner (KernelSU) - applies the saved profile at boot.
# The WebUI writes /data/adb/modules/vmuru-ui/config.sh; if it is missing the
# built-in defaults below are used.
MODDIR=${0%/*}

# Wait past boot_completed so vendor init and PowerHAL finish late writes first.
until [ "$(getprop sys.boot_completed)" = "1" ]; do sleep 1; done
sleep 20

setv() { [ -e "$1" ] && echo "$2" > "$1" 2>/dev/null; }

# Built-in default profile aligned with vmuru kernel and init.a12s.rc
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

# Source WebUI overrides last so user settings win over the defaults above.
[ -f "$MODDIR/config.sh" ] && . "$MODDIR/config.sh"
