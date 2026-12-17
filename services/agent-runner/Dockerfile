# Build from the repository root:  docker compose -f docker-compose.agent-platform.yml up -d --build
FROM node:22-bookworm-slim

# Tools the bundled skills (docx, pptx, xlsx, pdf, canvas, gif ...) expect.
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates curl ffmpeg git python3 python3-pip python3-venv make g++ \
    pandoc poppler-utils qpdf libreoffice-core libreoffice-writer libreoffice-calc libreoffice-impress fonts-dejavu \
    && rm -rf /var/lib/apt/lists/*
RUN pip3 install --no-cache-dir --break-system-packages \
    python-docx openpyxl python-pptx pypdf pdfplumber reportlab pandas pillow imageio numpy markitdown
RUN npm install -g docx pptxgenjs

WORKDIR /runner
COPY services/agent-runner/package.json ./
COPY services/agent-runner/server.mjs ./
COPY skills ./skills
COPY services/agent-runner/skills ./skills
RUN mkdir -p /workspaces && useradd --create-home --uid 10001 agent && chown -R agent:agent /runner /workspaces

USER agent
ENV WORKSPACE_ROOT=/workspaces
ENV SKILLS_ROOT=/runner/skills
ENV NODE_PATH=/usr/local/lib/node_modules
ENV PORT=8080
EXPOSE 8080
CMD ["node", "server.mjs"]
