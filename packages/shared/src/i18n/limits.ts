/** Limits of a language definition: one place for the player contract and the admin writes (4.3). */
export const MAX_LANGUAGE_CODE = 35;
export const MAX_LANGUAGE_NAME = 80;
export const MAX_LANGUAGE_STRING = 500;
export const MAX_LANGUAGE_STRINGS = 200;
export const MAX_PLAYER_LANGUAGES = 30;
/** Same rule as the database CHECK "Language_code_check": lower-case ISO 639 plus optional subtags. */
export const LANGUAGE_CODE_PATTERN = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/;
