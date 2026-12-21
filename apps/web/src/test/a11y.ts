import axe from 'axe-core';

/** Runs axe-core on a rendered container and returns readable violations. */
export async function a11yViolations(container: Element): Promise<string[]> {
  const results = await axe.run(container, {
    // jsdom has no layout/paint, so colour contrast cannot be computed here.
    // Contrast is covered by the token choices (see docs/UX-ACCESSIBILITY.md) and a manual check.
    rules: { 'color-contrast': { enabled: false } },
  });
  return results.violations.map((v) => `${v.id}: ${v.help} (${v.nodes.length} nodes)`);
}
