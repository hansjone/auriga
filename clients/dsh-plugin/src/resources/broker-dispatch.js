/** Fixed operation dispatch; callers cannot choose a URL or transport.
 * @param {any} broker @param {string} operation @param {any} input */
export function dispatchResource(broker, operation, input) {
  switch (operation) {
    case 'listResourcePackages':
      return broker.call('listResourcePackages', input);
    case 'createResourcePackage':
      return broker.call('createResourcePackage', input);
    case 'getResourcePackage':
      return broker.call('getResourcePackage', input);
    case 'patchResourcePackage':
      return broker.call('patchResourcePackage', input);
    case 'listResourceVersions':
      return broker.call('listResourceVersions', input);
    case 'uploadResourceVersion':
      return broker.call('uploadResourceVersion', input);
    case 'getResourceVersion':
      return broker.call('getResourceVersion', input);
    case 'submitResourceVersion':
      return broker.call('submitResourceVersion', input);
    case 'downloadResourceContent':
      return broker.call('downloadResourceContent', input);
    case 'getResourceRevocations':
      return broker.call('getResourceRevocations', input);
    case 'createMemberResourceDownloadTicket':
      return broker.call('createMemberResourceDownloadTicket', input);
    case 'consumeMemberResourceDownloadTicket':
      return broker.call('consumeMemberResourceDownloadTicket', input);
    case 'listMemberResourceInstallations':
      return broker.call('listMemberResourceInstallations', input);
    case 'selectMemberResourceInstallation':
      return broker.call('selectMemberResourceInstallation', input);
    case 'reportMemberResourceInstallation':
      return broker.call('reportMemberResourceInstallation', input);
    case 'UnifiedListResourcePackages':
      return broker.call('UnifiedListResourcePackages', input);
    case 'UnifiedCreateResourcePackage':
      return broker.call('UnifiedCreateResourcePackage', input);
    case 'UnifiedGetResourcePackage':
      return broker.call('UnifiedGetResourcePackage', input);
    case 'UnifiedSetPluginStar':
      return broker.call('UnifiedSetPluginStar', input);
    case 'UnifiedListResourceVersions':
      return broker.call('UnifiedListResourceVersions', input);
    case 'UnifiedUploadResourceVersion':
      return broker.call('UnifiedUploadResourceVersion', input);
    case 'UnifiedGetResourceVersion':
      return broker.call('UnifiedGetResourceVersion', input);
    case 'UnifiedSubmitResourceVersion':
      return broker.call('UnifiedSubmitResourceVersion', input);
    case 'UnifiedCancelResourceSubmission':
      return broker.call('UnifiedCancelResourceSubmission', input);
    case 'UnifiedDeleteResourceVersion':
      return broker.call('UnifiedDeleteResourceVersion', input);
    case 'UnifiedDeleteResourcePackage':
      return broker.call('UnifiedDeleteResourcePackage', input);
    case 'UnifiedGovernanceListReview':
      return broker.call('UnifiedGovernanceListReview', input);
    case 'UnifiedGovernanceListPublished':
      return broker.call('UnifiedGovernanceListPublished', input);
    case 'UnifiedGovernanceGetReview':
      return broker.call('UnifiedGovernanceGetReview', input);
    case 'UnifiedGovernanceDecideReview':
      return broker.call('UnifiedGovernanceDecideReview', input);
    case 'UnifiedGovernanceGetTaxonomy':
      return broker.call('UnifiedGovernanceGetTaxonomy', input);
    case 'UnifiedGovernanceGetPackage':
      return broker.call('UnifiedGovernanceGetPackage', input);
    case 'UnifiedGovernanceGetVersion':
      return broker.call('UnifiedGovernanceGetVersion', input);
    case 'UnifiedGovernancePublishVersion':
      return broker.call('UnifiedGovernancePublishVersion', input);
    case 'UnifiedGovernanceDeprecateVersion':
      return broker.call('UnifiedGovernanceDeprecateVersion', input);
    case 'UnifiedGovernanceWithdrawVersion':
      return broker.call('UnifiedGovernanceWithdrawVersion', input);
    case 'UnifiedGovernanceArchivePackage':
      return broker.call('UnifiedGovernanceArchivePackage', input);
    case 'UnifiedGovernanceGetImpact':
      return broker.call('UnifiedGovernanceGetImpact', input);
    case 'UnifiedGovernancePreviewCleanup':
      return broker.call('UnifiedGovernancePreviewCleanup', input);
    case 'UnifiedGovernanceExecuteCleanup':
      return broker.call('UnifiedGovernanceExecuteCleanup', input);
    case 'UnifiedDownloadResourceManifest':
      return broker.call('UnifiedDownloadResourceManifest', input);
    case 'UnifiedCreateDownloadTicket':
      return broker.call('UnifiedCreateDownloadTicket', input);
    case 'UnifiedDownloadArtifact':
      return broker.call('UnifiedDownloadArtifact', input);
    case 'UnifiedListInstallations':
      return broker.call('UnifiedListInstallations', input);
    case 'UnifiedSelectInstallation':
      return broker.call('UnifiedSelectInstallation', input);
    case 'UnifiedRequestCatalogInstallAccess':
      return broker.call('UnifiedRequestCatalogInstallAccess', input);
    case 'UnifiedDesktopResults':
      return broker.call('UnifiedDesktopResults', input);
    case 'UnifiedDesktopPlan':
      return broker.call('UnifiedDesktopPlan', input);
    case 'UnifiedReportInstallation':
      return broker.call('UnifiedReportInstallation', input);
    case 'UnifiedRenewInstallation':
      return broker.call('UnifiedRenewInstallation', input);
    case 'UnifiedDownloadVersionArtifact':
      return broker.call('UnifiedDownloadVersionArtifact', input);
    default:
      throw Object.assign(new Error('common.validation_failed'), {
        code: 'common.validation_failed',
      });
  }
}
