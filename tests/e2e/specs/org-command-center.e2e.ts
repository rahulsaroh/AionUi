/**
 * Organization Command Center – live-app end-to-end verification.
 *
 * Exercises the real Electron app, SQLite persistence (org_goals, org_milestones,
 * org_tasks, org_task_events), Command Center UI tabs, and reload persistence.
 */
import { test, expect } from '../fixtures';
import { createErrorCollector, waitForSettle } from '../helpers';

test.describe('Organization Command Center', () => {
  test('creates goal, tasks, verifies daily/weekly counts, and persists across reload', async ({ page }) => {
    const collector = createErrorCollector(page);
    await waitForSettle(page);

    // Verify IPC bridge methods are wired in the live Electron preload
    const hasOrgTasksApi = await page.evaluate(() => {
      const api = (window as unknown as { electronAPI?: Record<string, unknown> }).electronAPI;
      return Boolean(
        api &&
        typeof api.orgTasksCreate === 'function' &&
        typeof api.orgTasksList === 'function' &&
        typeof api.orgTasksGetReport === 'function' &&
        typeof api.orgGoalsCreate === 'function' &&
        typeof api.orgGoalsList === 'function'
      );
    });
    expect(hasOrgTasksApi).toBe(true);

    // Create a goal, milestone, and tasks through the real Electron IPC -> SQLite -> UI
    const seedResult = await page.evaluate(async () => {
      const api = (window as unknown as { electronAPI: Record<string, (...args: unknown[]) => Promise<any>> })
        .electronAPI;

      const goal = await api.orgGoalsCreate({
        name: 'Weekly Video Launch',
        outcome: 'Publish weekly product video',
      });
      const milestone = await api.orgMilestonesCreate({
        goalId: goal.id,
        title: 'Script & Recording Complete',
      });

      const completedTask = await api.orgTasksCreate({
        title: 'Finalize script',
        goalId: goal.id,
        milestoneId: milestone.id,
        priority: 'high',
        status: 'in_progress',
      });
      await api.orgTasksUpdate({
        id: completedTask.id,
        status: 'completed',
      });

      const blockedTask = await api.orgTasksCreate({
        title: 'Export final render',
        goalId: goal.id,
        priority: 'urgent',
        status: 'blocked',
        blockerReason: 'Waiting on B-roll assets',
      });

      const reviewTask = await api.orgTasksCreate({
        title: 'Review thumbnail design',
        goalId: goal.id,
        priority: 'normal',
        status: 'ready_for_review',
      });

      const todayReport = await api.orgTasksGetReport({ period: 'today' });
      const weekReport = await api.orgTasksGetReport({ period: 'week' });

      return {
        goalId: goal.id,
        completedTaskId: completedTask.id,
        blockedTaskId: blockedTask.id,
        reviewTaskId: reviewTask.id,
        todayReport,
        weekReport,
      };
    });

    expect(seedResult.todayReport.completedInPeriod).toBeGreaterThanOrEqual(1);
    expect(seedResult.weekReport.completedInPeriod).toBeGreaterThanOrEqual(1);
    expect(seedResult.todayReport.currentlyBlocked).toBeGreaterThanOrEqual(1);
    expect(seedResult.todayReport.needsReviewCount).toBeGreaterThanOrEqual(1);

    // Navigate to Organization Command Center UI
    await page.evaluate(() => {
      window.location.hash = '#/organization';
    });
    await waitForSettle(page);

    // Dismiss master root modal if present
    const skipBtn = page.getByRole('button', { name: /skip|later|cancel|close/i }).first();
    if (await skipBtn.isVisible({ timeout: 2000 }).catch(() => false)) {
      await skipBtn.click();
    }

    // Open Command Center from sidebar or toolbar
    const cmdCenterBtn = page.getByText('Command Center').first();
    if (await cmdCenterBtn.isVisible({ timeout: 3000 }).catch(() => false)) {
      await cmdCenterBtn.click();
      await waitForSettle(page);
    }

    // Reload window and verify SQLite persistence
    await page.reload();
    await waitForSettle(page);

    const afterReload = await page.evaluate(async (ids) => {
      const api = (window as unknown as { electronAPI: Record<string, (...args: unknown[]) => Promise<any>> })
        .electronAPI;
      const goals = await api.orgGoalsList();
      const tasksRes = await api.orgTasksList({ limit: 100 });
      const events = await api.orgTasksGetEvents(ids.completedTaskId);
      return {
        hasGoal: goals.some((g: { id: string }) => g.id === ids.goalId),
        taskCount: tasksRes.total,
        hasCompleted: tasksRes.tasks.some(
          (t: { id: string; status: string }) => t.id === ids.completedTaskId && t.status === 'completed'
        ),
        hasBlocked: tasksRes.tasks.some(
          (t: { id: string; status: string }) => t.id === ids.blockedTaskId && t.status === 'blocked'
        ),
        hasReview: tasksRes.tasks.some(
          (t: { id: string; status: string }) => t.id === ids.reviewTaskId && t.status === 'ready_for_review'
        ),
        eventTypes: events.map((e: { type: string }) => e.type),
      };
    }, seedResult);

    expect(afterReload.hasGoal).toBe(true);
    expect(afterReload.taskCount).toBeGreaterThanOrEqual(3);
    expect(afterReload.hasCompleted).toBe(true);
    expect(afterReload.hasBlocked).toBe(true);
    expect(afterReload.hasReview).toBe(true);
    expect(afterReload.eventTypes).toContain('completed');

    expect(collector.critical()).toHaveLength(0);
  });
});
