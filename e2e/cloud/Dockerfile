ARG NODE_IMAGE
FROM ${NODE_IMAGE}
LABEL io.auriga.dsh.cloud="1"
WORKDIR /opt/fixture
COPY deploy/compose/real-dsh/cloud ./cloud
COPY e2e/cloud/client.mjs e2e/cloud/probe.mjs ./
USER 200000:200000
ENTRYPOINT ["node", "/opt/fixture/client.mjs"]
