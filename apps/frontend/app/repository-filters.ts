type FilterableFile = {
  originalName: string;
  classification: string;
  department?: { id?: string } | null;
  currentVersion?: { scanStatus: string } | null;
};

type FileFilters = {
  departmentId: string;
  classification: string;
  scanStatus: string;
  extension: string;
};

export function filterRepositoryFiles<T extends FilterableFile>(files: T[], filters: FileFilters): T[] {
  const extension = filters.extension.trim().replace(/^\./, "").toLowerCase();
  return files.filter((file) =>
    (!filters.departmentId || file.department?.id === filters.departmentId) &&
    (!filters.classification || file.classification === filters.classification) &&
    (!filters.scanStatus || file.currentVersion?.scanStatus === filters.scanStatus) &&
    (!extension || file.originalName.toLowerCase().endsWith(`.${extension}`))
  );
}
