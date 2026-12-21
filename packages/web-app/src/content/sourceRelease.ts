/**
 * The one switch for everything on the website that says the source is public or links to it:
 * the GitHub button, the homepage section, the footer icon and the docs section.
 * Staging and Dev always show them (see openSource.ts). Set this to `true` when
 * github.com/Aglit-AI/monorepo is public, then deploy Production.
 * Kept free of imports so the build scripts can read it.
 */
export const SOURCE_REPO_PUBLIC: boolean = false;
