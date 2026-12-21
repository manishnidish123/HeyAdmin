import { ONBOARDING_STEPS, type OnboardingStep } from '@hey-agent/shared';
import { withTenant, type Database } from '@hey-agent/database';

export interface OnboardingItem {
  step: OnboardingStep;
  done: boolean;
}

type StoredState = {
  steps?: Partial<Record<OnboardingStep, { done: boolean; updatedAt: string }>>;
};

function toItems(raw: unknown): OnboardingItem[] {
  const state = (raw ?? {}) as StoredState;
  return ONBOARDING_STEPS.map((step) => ({ step, done: state.steps?.[step]?.done ?? false }));
}

export async function getOnboarding(
  db: Database,
  tenantId: string,
  userId: string,
): Promise<OnboardingItem[]> {
  const tenant = await withTenant(db, { tenantId, userId }, (tx) =>
    tx.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { onboardingState: true } }),
  );
  return toItems(tenant.onboardingState);
}

/** Marks a step done or not done. Derived completion (e.g. "has an agent") is added with each module. */
export async function setOnboardingStep(
  db: Database,
  tenantId: string,
  userId: string,
  step: OnboardingStep,
  done: boolean,
): Promise<OnboardingItem[]> {
  return withTenant(db, { tenantId, userId }, async (tx) => {
    const tenant = await tx.tenant.findUniqueOrThrow({
      where: { id: tenantId },
      select: { onboardingState: true },
    });
    const state = (tenant.onboardingState ?? {}) as StoredState;
    const next: StoredState = {
      steps: { ...state.steps, [step]: { done, updatedAt: new Date().toISOString() } },
    };
    await tx.tenant.update({ where: { id: tenantId }, data: { onboardingState: next } });
    return toItems(next);
  });
}
