import type { CatalogReview, CatalogVersion } from './resourceCatalogApi';

const rank = { r1: 1, r2: 2, r3: 3 };

/** Effective publish/review gate used by admin UI (mirrors publicationBlockers). */
export function effectiveReviewQuorum(
  version: Pick<CatalogVersion, 'kind' | 'risk'>,
) {
  const r = version.risk;
  // Follow server assessment; R2/R3 still require two distinct + one security.
  const elevated = r.level !== 'r1' || r.minimumLevel !== 'r1';
  return {
    required: Math.max(r.requiredReviewers, elevated ? 2 : 1),
    security: Math.max(r.requiredSecurityReviewers, elevated ? 1 : 0),
    snapshotRequired: r.requiredReviewers,
    snapshotSecurity: r.requiredSecurityReviewers,
    elevated,
  };
}

export function riskOptions(review: CatalogReview) {
  const r = review.version.risk;
  return (['r1', 'r2', 'r3'] as const).filter(
    (x) => rank[x] >= Math.max(rank[r.level], rank[r.minimumLevel]),
  );
}
function reviewVotes(review: CatalogReview, revision: number) {
  const v = review.version;
  const current = review.decisions.filter(
    (d) =>
      d.versionRevision === revision &&
      d.digest === v.digest &&
      d.reviewerId !== review.authorId,
  );
  const latest = new Map(current.map((d) => [d.reviewerId, d]));
  const approvals = [...latest.values()].filter(
    (d) => d.decision === 'approve',
  );

  return { latest, approvals };
}

// The review contains decisions for this review ID only. Release, withdrawal
// and re-publication advance the version revision without new votes. For
// history, show only the latest reviewed revision of this exact artifact.
// The publication gate below still requires the current version revision.
export function reviewStats(review: CatalogReview) {
  const v = review.version;
  let revision = v.revision;
  if (v.state === 'published' && review.status === 'approved') {
    revision = 0;
    for (const vote of review.decisions) {
      if (
        vote.digest === v.digest &&
        vote.reviewerId !== review.authorId &&
        vote.versionRevision < v.revision &&
        vote.versionRevision > revision
      ) {
        revision = vote.versionRevision;
      }
    }
  }
  const { approvals } = reviewVotes(review, revision);
  const quorum = effectiveReviewQuorum(v);
  return {
    ...quorum,
    actual: approvals.length,
    secActual: approvals.filter((d) => d.role === 'security').length,
    secRequired: quorum.security,
  };
}
export function publicationReady(review: CatalogReview, memberId: string) {
  return publicationBlockers(review, memberId).length === 0;
}
export function publicationBlockers(review: CatalogReview, memberId: string) {
  const v = review.version;
  const issues: { code: string; actual?: number; required?: number }[] = [];
  if (!memberId || review.authorId === memberId)
    issues.push({ code: 'author' });
  if (review.status !== 'approved' || v.state !== 'approved')
    issues.push({ code: 'awaitingApproval' });
  const { latest, approvals } = reviewVotes(review, v.revision);
  const { required, security } = effectiveReviewQuorum(v);
  if ([...latest.values()].some((d) => d.decision === 'reject'))
    issues.push({ code: 'hasRejection' });
  if (approvals.length < required)
    issues.push({
      code: 'missingReviewers',
      actual: approvals.length,
      required,
    });
  const actual = approvals.filter((d) => d.role === 'security').length;
  if (actual < security)
    issues.push({ code: 'missingSecurity', actual, required: security });
  return issues;
}

export function textDiff(before: string, after: string) {
  const a = before.split('\n'),
    b = after.split('\n');
  return Array.from({ length: Math.max(a.length, b.length) }, (_, i) => ({
    line: i + 1,
    before: a[i] ?? '',
    after: b[i] ?? '',
    changed: a[i] !== b[i],
  }));
}
