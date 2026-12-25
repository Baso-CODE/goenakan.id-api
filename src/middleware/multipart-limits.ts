// Keep declared endpoint file counts, cap form parser resources.
export function multipartLimits(fileMiB: number, files: number, fields = 100) {
  return {
    fileSize: fileMiB * 1024 * 1024,
    files,
    fields,
    parts: files + fields + 1,
    fieldSize: 4 * 1024 * 1024,
    fieldNameSize: 100,
    fieldArrayIndexLimit: 200,
  };
}
