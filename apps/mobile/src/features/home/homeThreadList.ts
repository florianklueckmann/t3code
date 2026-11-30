import * as HomeProjectScopes from "@t3tools/client-runtime/state/home-project-scopes";
import {
  isProjectGroupInArea,
  listProjectAreas,
  offersNoAreaFilter,
  resolveAreaScopedProjectKeys,
  resolveProjectAreaScope,
  type ProjectAreaScope,
} from "@t3tools/client-runtime/state/project-areas";
import { pickableProjectGroups } from "@t3tools/client-runtime/state/project-grouping";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type {
  EnvironmentId,
  ScopedProjectRef,
  SidebarProjectGroupingMode,
} from "@t3tools/contracts";

import { m, type MessageResolver } from "../../i18n/messages";

export {
  findHomeProjectScope,
  homeProjectIconFallbacksByKey,
  resolveHomeProjectFilterScope,
  sortHomeProjectScopes,
  type HomeProjectScope,
  type HomeProjectSortOrder,
} from "@t3tools/client-runtime/state/home-project-scopes";

export function buildHomeProjectScopes(
  input: {
    readonly projects: ReadonlyArray<EnvironmentProject>;
    readonly environmentId: EnvironmentId | null;
    readonly projectGroupingMode: SidebarProjectGroupingMode;
  },
  resolve: MessageResolver = m,
): ReadonlyArray<HomeProjectScopes.HomeProjectScope> {
  return HomeProjectScopes.buildHomeProjectScopes(input, resolve);
}

const areaGroup = (scope: HomeProjectScopes.HomeProjectScope) => ({
  memberProjects: scope.projects,
  memberProjectRefs: scope.projectRefs,
});

/** The filter's area rows: each area of the listed projects, then "No area" where it narrows. */
export function homeAreaFilterOptions(scopes: ReadonlyArray<HomeProjectScopes.HomeProjectScope>): {
  readonly areas: readonly string[];
  readonly noArea: boolean;
} {
  const groups = pickableProjectGroups(scopes).map(areaGroup);
  return { areas: listProjectAreas(groups), noArea: offersNoAreaFilter(groups) };
}

/** The saved area as it applies to the listed projects, and the projects it lists; null lists all. */
export function resolveHomeAreaFilter(
  scopes: ReadonlyArray<HomeProjectScopes.HomeProjectScope>,
  saved: ProjectAreaScope | null,
): {
  readonly scope: ProjectAreaScope;
  readonly projectRefs: ReadonlyArray<ScopedProjectRef>;
  readonly scopedProjectKeys: ReadonlySet<string>;
} | null {
  const groups = pickableProjectGroups(scopes).map(areaGroup);
  const scope = resolveProjectAreaScope(groups, saved);
  const scopedProjectKeys =
    scope === null ? null : resolveAreaScopedProjectKeys(groups, scope.area);
  if (scope === null || scopedProjectKeys === null) return null;
  return {
    scope,
    projectRefs: groups
      .filter((group) => isProjectGroupInArea(group, scope.area))
      .flatMap((group) => group.memberProjectRefs),
    scopedProjectKeys,
  };
}
