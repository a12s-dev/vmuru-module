#!/system/bin/sh
# Vmuru Tuner installer customization.
# Requests KernelSU hot install so updates take effect immediately with no reboot.

MODULE_HOT_INSTALL_REQUEST=true
MODULE_HOT_RUN_SCRIPT=apply.sh

# Preserve the user's saved WebUI profile across module updates.
OLD_CFG="/data/adb/modules/$MODID/config.sh"
if [ -f "$OLD_CFG" ]; then
  cp -af "$OLD_CFG" "$MODPATH/config.sh"
  ui_print "- Preserved saved profile (config.sh)"
fi

set_perm "$MODPATH/apply.sh" 0 0 0755
set_perm "$MODPATH/service.sh" 0 0 0755
set_perm "$MODPATH/action.sh" 0 0 0755

if [ "$KSU_HAS_HOT_INSTALL" = "true" ]; then
  ui_print "- KernelSU hot install enabled: applying live without reboot"
else
  ui_print "- Installed (reboot required on this manager version)"
fi
