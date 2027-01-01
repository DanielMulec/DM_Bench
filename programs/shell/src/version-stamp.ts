import { readFileSync } from "node:fs";

const plainVersion = /^\d+\.\d+\.\d+$/u;
const commitHash = /^[0-9a-f]{40}$/u;
const stampForm = /^(\d+\.\d+\.\d+)-local\.(\d+)\.([0-9a-f]{12})$/u;

export const versionStamp = (build: {
  readonly version: string;
  /** Milliseconds since 1970. */
  readonly time: number;
  /** The full hash of the commit that was built. */
  readonly commit: string;
}): string => {
  if (!plainVersion.test(build.version)) {
    throw new Error(`${build.version} is no version of the form <major>.<minor>.<patch>.`);
  }
  if (!Number.isSafeInteger(build.time) || build.time < 0) {
    throw new Error(`${build.time} is no time in whole milliseconds since 1970.`);
  }
  if (!commitHash.test(build.commit)) {
    throw new Error(`${build.commit} is no full commit hash.`);
  }
  return `${build.version}-local.${build.time}.${build.commit.slice(0, 12)}`;
};

export const isVersionStamp = (version: string): boolean => stampForm.test(version);

export const commitOfStamp = (version: string): string | undefined => stampForm.exec(version)?.[3];

export const versionOfPackage = (manifestFile: string): string => {
  const manifest: unknown = JSON.parse(readFileSync(manifestFile, "utf8"));
  const version =
    typeof manifest === "object" && manifest !== null && "version" in manifest
      ? manifest.version
      : undefined;
  if (typeof version !== "string" || !plainVersion.test(version)) {
    throw new Error(`${manifestFile} names no version of the form <major>.<minor>.<patch>.`);
  }
  return version;
};
