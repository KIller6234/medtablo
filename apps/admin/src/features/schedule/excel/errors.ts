/** File-level problems found before or while reading the spreadsheet (all shown in Ukrainian). */
export const FILE_ERROR_CODES = [
  'wrong_extension',
  'file_empty',
  'file_too_large',
  'not_xlsx',
  'zip_unsafe',
  'unreadable',
] as const;
export type FileErrorCode = (typeof FILE_ERROR_CODES)[number];

export interface FileError {
  code: FileErrorCode;
}
