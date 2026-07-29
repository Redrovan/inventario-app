# ─── Etapa 1: builder ────────────────────────────────────────────────────────
# Instala dependencias y ejecuta los tests.

# Si npm test falla, el build falla aquí y la imagen no se produce.
FROM node:20-slim AS builder

WORKDIR /app

# Copiar manifiestos de dependencias primero (aprovecha la caché de capas)
COPY package.json package-lock.json ./

# Instalar dependencias de producción y desarrollo
RUN npm ci

# Copiar el resto del código fuente
COPY server.js db.js ./
COPY public/ ./public/
COPY data/.gitkeep ./data/.gitkeep

# Ejecutar tests — el build falla si algún test falla
RUN npm test

# ─── Etapa 2: runner ─────────────────────────────────────────────────────────
# Imagen final mínima: solo lo necesario para ejecutar la aplicación.
FROM node:20-slim AS runner

# Parchear paquetes del SO para eliminar CVEs detectados por Trivy
# (apt-get upgrade aplica los parches disponibles en la imagen base)
RUN apt-get update && apt-get upgrade -y && rm -rf /var/lib/apt/lists/*

# Crear usuario no-root para seguridad
RUN groupadd -r appgroup && useradd -r -g appgroup appuser

WORKDIR /app

# Copiar solo lo necesario desde la etapa builder
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/server.js ./server.js
COPY --from=builder /app/db.js ./db.js
COPY --from=builder /app/public ./public
COPY --from=builder /app/package.json ./package.json

# Crear directorio de datos con permisos para el usuario no-root
RUN mkdir -p data && chown -R appuser:appgroup /app

USER appuser

EXPOSE 3000

# Variables de entorno con valores por defecto (sobreescribibles en Kubernetes)
ENV PORT=3000 \
    APP_VERSION=v1 \
    APP_COLOR=blue \
    SIMULATE_FAILURE=false \
    STARTUP_DELAY_SECONDS=0

CMD ["node", "server.js"]
