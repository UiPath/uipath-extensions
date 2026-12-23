// The build repository (wf) copies its
// build scripts and tests over this tree and imports the symbols below.
// wf is internal and this repository is public, so CI here cannot run the
// wf tests. This file fails typecheck and test when a symbol that wf
// imports is renamed or removed. Before you merge such a change, run the
// wf workflow index-compat.yml on your branch, then change wf to match.
// To refresh this list, read the relative imports of the files in the wf
// overlay.txt that point outside that list.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  ACTIVITIES_FILE,
  type Activity,
  activitiesFrom,
  activitiesShape,
  activityNames,
} from "../scripts/activities.ts";
import {
  CONNECTOR_KEY,
  connectorKeyFor,
  readConnectorZip,
} from "../scripts/connector-zip.ts";
import {
  compactJson,
  type Display,
  displayFromManifest,
  displayShape,
  iconPath,
  MAX_MANIFEST_BYTES,
  readNupkgManifest,
} from "../scripts/display.ts";
import {
  type ExecResult,
  isEntryPoint,
  type Run,
  run,
} from "../scripts/exec.ts";
import {
  createApi,
  type GhApi,
  requireEnv,
  runMain,
  setOutputs,
} from "../scripts/gh-api.ts";
import {
  CONNECTOR_METADATA,
  isNodeKind,
  type Kind,
  NODE_KINDS,
  readNupkgKind,
} from "../scripts/kind.ts";
import { loadLibrary } from "../scripts/library.ts";
import {
  findNodeFolder,
  nodeFoldersOf,
  nodeIdOf,
  parseNodePath,
} from "../scripts/node-path.ts";
import { readPackArtifact } from "../scripts/pack-artifact.ts";
import {
  ARTIFACT_CONNECTOR,
  ARTIFACT_ICON,
  ARTIFACT_MANIFEST,
  isConnectorFolder,
} from "../scripts/pack-node.ts";
import { check, PATTERNS, REGISTRATION_FILE } from "../scripts/patterns.ts";
import { type Publisher, readPublishers } from "../scripts/publishers.ts";
import { pyprojectVersion } from "../scripts/pyproject.ts";
import {
  asSourceRegistration,
  changedPaths,
  type Files,
  indexReader,
  readNodeFiles,
  type SourceRegistration,
  tierOf,
} from "../scripts/registration.ts";
import {
  createReleaseStore,
  immutableBlocker,
  packageTag,
  type ReleaseInfo,
  type ReleaseStore,
  removeMutable,
} from "../scripts/releases.ts";
import { writePackManifest } from "../scripts/run-gates.ts";
import { validateRegistration } from "../scripts/validate-registration.ts";
import {
  compareVersions,
  isVersion,
  ordinal,
  parseVersion,
  precedenceKey,
} from "../scripts/versions.ts";
import { fakeApi, REPO } from "./fake-api.ts";
import {
  type FakeStoreOptions,
  fakeStore,
  release,
} from "./helpers/fake-store.ts";
import {
  dispatchingRun,
  NODE_DISPLAY,
  NODE_MANIFEST,
  nupkgEntries,
  zipOf,
} from "./helpers/nupkg.ts";
import { pngOf } from "./helpers/png.ts";

type WfImportedTypes = [
  Activity,
  Display,
  ExecResult,
  Run,
  GhApi,
  Kind,
  Files,
  SourceRegistration,
  Publisher,
  ReleaseInfo,
  ReleaseStore,
  FakeStoreOptions,
];

const WF_VALUES: Record<string, Record<string, unknown>> = {
  "scripts/activities.ts": {
    ACTIVITIES_FILE,
    activitiesFrom,
    activitiesShape,
    activityNames,
  },
  "scripts/connector-zip.ts": {
    CONNECTOR_KEY,
    connectorKeyFor,
    readConnectorZip,
  },
  "scripts/display.ts": {
    MAX_MANIFEST_BYTES,
    compactJson,
    displayFromManifest,
    displayShape,
    iconPath,
    readNupkgManifest,
  },
  "scripts/exec.ts": { isEntryPoint, run },
  "scripts/gh-api.ts": { createApi, requireEnv, runMain, setOutputs },
  "scripts/kind.ts": {
    CONNECTOR_METADATA,
    NODE_KINDS,
    isNodeKind,
    readNupkgKind,
  },
  "scripts/library.ts": { loadLibrary },
  "scripts/node-path.ts": {
    findNodeFolder,
    nodeFoldersOf,
    nodeIdOf,
    parseNodePath,
  },
  "scripts/pack-artifact.ts": { readPackArtifact },
  "scripts/pack-node.ts": {
    ARTIFACT_CONNECTOR,
    ARTIFACT_ICON,
    ARTIFACT_MANIFEST,
    isConnectorFolder,
  },
  "scripts/patterns.ts": { PATTERNS, REGISTRATION_FILE, check },
  "scripts/publishers.ts": { readPublishers },
  "scripts/pyproject.ts": { pyprojectVersion },
  "scripts/registration.ts": {
    asSourceRegistration,
    changedPaths,
    indexReader,
    readNodeFiles,
    tierOf,
  },
  "scripts/releases.ts": {
    createReleaseStore,
    immutableBlocker,
    packageTag,
    removeMutable,
  },
  "scripts/run-gates.ts": { writePackManifest },
  "scripts/validate-registration.ts": { validateRegistration },
  "scripts/versions.ts": {
    compareVersions,
    isVersion,
    ordinal,
    parseVersion,
    precedenceKey,
  },
  "tests/fake-api.ts": { REPO, fakeApi },
  "tests/helpers/fake-store.ts": { fakeStore, release },
  "tests/helpers/nupkg.ts": {
    NODE_DISPLAY,
    NODE_MANIFEST,
    dispatchingRun,
    nupkgEntries,
    zipOf,
  },
  "tests/helpers/png.ts": { pngOf },
};

const WF_PACKAGES = ["fflate", "vitest", "yaml"];
const WF_SCRIPTS = ["lint", "typecheck", "test"];

describe("the symbols that wf imports", () => {
  it("keeps the types, which typecheck proves", () => {
    const types: WfImportedTypes | undefined = undefined;
    expect(types).toBeUndefined();
  });

  it.each(Object.entries(WF_VALUES))("%s exports them", (_path, values) => {
    for (const [name, value] of Object.entries(values)) {
      expect(value, name).not.toBeUndefined();
    }
  });
});

describe("the package that wf installs", () => {
  const pkg = JSON.parse(
    readFileSync(new URL("../package.json", import.meta.url), "utf8"),
  ) as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
    scripts?: Record<string, string>;
  };

  it.each(WF_PACKAGES)("keeps %s", (name) => {
    expect({ ...pkg.dependencies, ...pkg.devDependencies }).toHaveProperty(
      name,
    );
  });

  it.each(WF_SCRIPTS)("keeps the npm script %s", (name) => {
    expect(pkg.scripts).toHaveProperty(name);
  });
});
