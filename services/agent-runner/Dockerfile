FROM node:22-bookworm-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates curl ffmpeg git python3 make g++ \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /runner
COPY package.json ./
COPY server.mjs ./
COPY skills ./skills
RUN mkdir -p /workspaces && useradd --create-home --uid 10001 agent && chown -R agent:agent /runner /workspaces

USER agent
ENV WORKSPACE_ROOT=/workspaces
ENV PORT=8080
EXPOSE 8080
CMD ["node", "server.mjs"]
