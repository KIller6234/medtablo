package ua.medtablo.player

/** Delay before the next reload attempt: 10 s, 20 s, 40 s, then capped at 60 s. Pure JVM. */
object RetryBackoff {
    const val BASE_SECONDS = 10
    const val MAX_SECONDS = 60

    /** [attempt] is 0 for the first retry after a failure. */
    fun delaySeconds(attempt: Int): Int {
        if (attempt < 0) return BASE_SECONDS
        var d = BASE_SECONDS
        repeat(attempt) {
            d *= 2
            if (d >= MAX_SECONDS) return MAX_SECONDS
        }
        return d
    }
}
