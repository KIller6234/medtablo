package ua.medtablo.player

/** Whether the player URL may be changed from the on-TV settings screen. Pure JVM. */
object SettingsPolicy {
    /** Release builds lock the URL (baked at build time) unless built with -PallowUrlEdit=true. */
    fun canEditUrl(isDebug: Boolean, allowUrlEdit: Boolean): Boolean = isDebug || allowUrlEdit
}
