#!/system/bin/sh
# Vmuru Tuner (KernelSU) - applies the saved profile at boot.
MODDIR=${0%/*}

# Wait past boot_completed so vendor init and PowerHAL finish late writes first.
until [ "$(getprop sys.boot_completed)" = "1" ]; do sleep 1; done
sleep 20

sh "$MODDIR/apply.sh" >/dev/null 2>&1
