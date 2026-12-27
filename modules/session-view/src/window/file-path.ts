/** A path from the Working Folder on, split into its folder, with its last slash, and its name. */
export const pathParts = (path: string): { readonly folder: string; readonly name: string } => {
  const slash = path.lastIndexOf("/");
  return { folder: path.slice(0, slash + 1), name: path.slice(slash + 1) };
};
