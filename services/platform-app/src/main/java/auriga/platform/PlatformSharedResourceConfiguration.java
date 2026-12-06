package auriga.platform;

import auriga.common.error.AurigaException;
import auriga.common.error.CommonErrors;
import auriga.contracts.node.v1.SharedDshBinding;
import auriga.contracts.node.v1.SharedDshResourceView;
import auriga.contracts.workspace.v1.GetSharedDshResourceSnapshotResponse;
import auriga.iam.api.PlatformSystemAgents;
import auriga.resource.api.SharedResourceResolution;
import auriga.workspace.api.SharedDshAuthority.ResourceInputs;
import auriga.workspace.api.SharedDshRuntimeResources;
import java.util.UUID;
import org.springframework.boot.autoconfigure.condition.ConditionalOnExpression;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

@Configuration(proxyBeanMethods = false)
@ConditionalOnExpression(
    "${auriga.platform.combined:false} && ${auriga.services.workspace.enabled:false} && ${auriga.services.resource.enabled:true}")
@ConditionalOnProperty(name = "auriga.workspace.shared-dsh.enabled", havingValue = "true")
public class PlatformSharedResourceConfiguration {
  @Bean
  SharedDshRuntimeResources combinedSharedRuntimeResources(
      SharedResourceResolution resources, PlatformSystemAgents agents) {
    return binding -> {
      var snapshot = snapshot(resources, agents, binding);
      return GetSharedDshResourceSnapshotResponse.newBuilder()
          .setView(snapshot.view())
          .addAllResources(snapshot.resources())
          .setRevocations(snapshot.revocations())
          .build();
    };
  }

  @Bean
  ResourceInputs combinedSharedResourceInputs(
      SharedResourceResolution resources, PlatformSystemAgents agents) {
    return new ResourceInputs() {
      @Override
      public String authorizationSetDigest(UUID tenant, UUID member) {
        return agents.find(member) == null
            ? resources.authorizationSetDigest(tenant, member)
            : resources.systemAuthorizationSetDigest(tenant);
      }

      @Override
      public SharedDshResourceView resourceView(SharedDshBinding binding) {
        return snapshot(resources, agents, binding).view();
      }
    };
  }

  private static SharedResourceResolution.Snapshot snapshot(
      SharedResourceResolution resources, PlatformSystemAgents agents, SharedDshBinding binding) {
    var agent = agents.find(UUID.fromString(binding.getMemberId()));
    if (agent == null) return resources.snapshot(binding);
    if (agent.placement() == null
        || !agent.placement().toString().equals(binding.getPlacementId())
        || !agent.instance().toString().equals(binding.getPhysicalInstanceId()))
      throw new AurigaException(CommonErrors.FORBIDDEN);
    return resources.systemSnapshot(binding);
  }
}
