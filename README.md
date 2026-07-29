# Universidad Politécnica Salesiana
## Sistemas Distribuidos — Práctica de CI/CD

**Proyecto:** `inventario-app` (De un commit a producción)  
**Integrantes:** Robinson Redrovan & Bryam Mejía  
**Fecha:** 27 de julio de 2026  

---

# inventario-app — CI/CD Pipeline Completo

Catálogo de inventario con interfaz web y base de datos local. Este repositorio incluye el pipeline completo de CI/CD construido como parte del Examen Final — Práctica CI/CD.

## Índice

1. [Qué es la app](#qué-es-la-app)
2. [Ejecutar en local](#ejecutar-en-local)
3. [Pipeline base (Docker + GitHub Actions + Kubernetes)](#pipeline-base)
4. [Estrategia Blue-Green](#estrategia-blue-green)
5. [Componentes adicionales](#componentes-adicionales)
   - [Manejo de secretos](#manejo-de-secretos)
   - [Readiness con arranque lento](#readiness-con-arranque-lento)
   - [Escaneo de seguridad con Trivy (extra)](#escaneo-de-seguridad-con-trivy)
6. [Glosario de estrategias](#glosario-de-estrategias)
7. [Variables de entorno](#variables-de-entorno)
8. [Endpoints](#endpoints)

---

## Qué es la app

Una app Node.js/Express con:

- **Interfaz web** (`public/index.html`, `public/app.js`, `public/styles.css`): tabla de productos con formulario y botón eliminar.
- **Base de datos local** (`db.js`): archivo JSON en `data/products.json` — sin motor externo.
- **API REST** completa (CRUD de productos).

---

## Ejecutar en local

```bash
npm install
npm start
# Abrir http://localhost:3000
```

### Verificar endpoints

```bash
curl http://localhost:3000/health
curl http://localhost:3000/version
curl http://localhost:3000/api/products
```

### Ejecutar tests

```bash
npm test
```

---

## Pipeline base

### Paso 1 — Construir imagen Docker localmente

```bash
# Construir (ejecuta npm test en la etapa builder; falla si los tests fallan)
docker build -t inventario-app:local .

# Ejecutar
docker run -p 3000:3000 --rm inventario-app:local

# Verificar
curl http://localhost:3000/health
curl http://localhost:3000/version
curl http://localhost:3000/api/products
```

> **Nota**: El Dockerfile es multi-stage. Si `npm test` falla, el `docker build` falla con código de salida no-cero y la imagen no se produce.

### Paso 2 — GitHub Actions (CI/CD)

El workflow `.github/workflows/ci-cd.yml` tiene dos jobs encadenados:

| Job | Qué hace |
|-----|----------|
| `build-test` | `npm ci` + `npm test` |
| `build-push` | Construye imagen → escanea con Trivy → publica en `ghcr.io` |

`build-push` solo se ejecuta si `build-test` terminó con éxito (`needs: build-test`).

La imagen se publica con dos tags:
- `ghcr.io/redrovan/inventario-app:<sha-del-commit>`
- `ghcr.io/redrovan/inventario-app:latest`

### Paso 3 — Despliegue en Minikube (Rolling Update)

```bash
# Iniciar Minikube
minikube start

# Autenticar Docker con ghcr.io (necesario para pull de imagen privada)
echo "<GITHUB_TOKEN>" | docker login ghcr.io -u Redrovan --password-stdin

# Crear Secret de autenticación para que Kubernetes pueda hacer pull
kubectl create secret docker-registry ghcr-secret \
  --docker-server=ghcr.io \
  --docker-username=Redrovan \
  --docker-password=<GITHUB_TOKEN>

# Aplicar manifiestos base
kubectl apply -f k8s/secret.yaml
kubectl apply -f k8s/deployment.yaml
kubectl apply -f k8s/service.yaml

# Verificar rollout
kubectl rollout status deployment/inventario-app

# Obtener URL del servicio en Minikube
minikube service inventario-app --url

# Verificar endpoints (reemplazar <URL> con la URL de minikube service)
curl <URL>/health
curl <URL>/version
curl <URL>/api/products
```

### Paso 4 — Forzar recreación de pod (observar pérdida de datos)

```bash
# Crear un producto desde la interfaz o con curl:
curl -X POST <URL>/api/products \
  -H "Content-Type: application/json" \
  -d '{"name":"Producto prueba","sku":"PRB-001","stock":10,"price":5.99}'

# Listar los pods
kubectl get pods

# Eliminar un pod (será recreado automáticamente)
kubectl delete pod <nombre-del-pod>

# Observar recreación
kubectl get pods -w

# Verificar que el producto ya no existe:
curl <URL>/api/products
```

**Observación esperada**: El producto creado desaparece porque la base de datos JSON (`data/products.json`) vive dentro del sistema de archivos efímero del pod. Al recrear el pod, el contenedor parte de la imagen original y la BD vuelve a su estado inicial (solo con los 3 productos seed). Esto es una consecuencia directa del diseño sin PersistentVolume — no es un error a corregir en esta tarea.

### Paso 5 — Actualización Rolling Update

```bash
# Actualizar la imagen a un nuevo tag (simula un nuevo deploy)
kubectl set image deployment/inventario-app \
  inventario-app=ghcr.io/redrovan/inventario-app:<nuevo-sha>

# Observar el rolling update en tiempo real
kubectl rollout status deployment/inventario-app

# Verificar que el servicio nunca dejó de responder
watch -n1 'curl -s <URL>/health'

# Si algo sale mal, revertir:
kubectl rollout undo deployment/inventario-app
```

---

## Estrategia Blue-Green

### Justificación de la elección

Se eligió **Blue-Green** sobre Canary por las siguientes razones técnicas específicas a esta aplicación:

1. **Base de datos local sin estado compartido**: Cada pod tiene su propio `products.json`. No hay consistencia entre pods de distintas versiones — mezclar tráfico entre v1 y v2 (Canary) podría generar respuestas inconsistentes para el mismo usuario.
2. **Corte instantáneo y reversible**: El cambio de selector del Service es atómico — no hay período de tráfico mixto. Si la versión nueva falla, revertir a Blue tarda menos de un segundo.
3. **Validación previa al corte**: Green se puede levantar y verificar completamente (con `curl` interno) antes de que reciba tráfico de usuarios.
4. **Simplicidad con recursos nativos**: Se implementa con dos Deployments + un Service con selector configurable, sin herramientas adicionales (sin Argo Rollouts, sin Istio).

### Despliegue Blue-Green

```bash
# Aplicar Secret (si no está aplicado aún)
kubectl apply -f k8s/secret.yaml

# Desplegar ambos slots
kubectl apply -f k8s/blue-green/deployment-blue.yaml
kubectl apply -f k8s/blue-green/deployment-green.yaml
kubectl apply -f k8s/blue-green/service-bluegreen.yaml

# Verificar que ambos deployments están listos
kubectl rollout status deployment/inventario-app-blue
kubectl rollout status deployment/inventario-app-green

# Obtener URL del servicio Blue-Green
minikube service inventario-app-bluegreen --url
# (usar esta URL como <BG_URL> en los comandos siguientes)
```

### Demostración del corte de tráfico

```bash
# ─── ANTES del corte: el tráfico va a BLUE (v1) ───────────────────────────
curl <BG_URL>/version
# Respuesta esperada: {"version":"v1","color":"blue",...}

# Verificar que Green está listo (sin recibir tráfico aún):
kubectl get pods -l slot=green

# ─── CORTE: cambiar selector de blue → green ──────────────────────────────
# IMPORTANTE: incluir AMBAS claves del selector para no perder `app` en el merge-patch
kubectl patch service inventario-app-bluegreen \
  -p '{"spec":{"selector":{"app":"inventario-app","slot":"green"}}}'

# ─── DESPUÉS del corte: el tráfico va a GREEN (v2) ────────────────────────
curl <BG_URL>/version
# Respuesta esperada: {"version":"v2","color":"green",...}

# Verificar que el corte fue instantáneo (ninguna petición perdida):
for i in $(seq 1 10); do curl -s <BG_URL>/version | grep color; done

# ─── REVERTIR a BLUE (rollback instantáneo) ───────────────────────────────
kubectl patch service inventario-app-bluegreen \
  -p '{"spec":{"selector":{"app":"inventario-app","slot":"blue"}}}'

curl <BG_URL>/version
# Respuesta esperada: {"version":"v1","color":"blue",...}
```

---

## Componentes adicionales

### Manejo de secretos

Se crea un Secret de Kubernetes con una `API_KEY` ficticia. El valor **nunca aparece en texto plano en ningún archivo versionado** — solo existe codificado en base64 en `k8s/secret.yaml`, y se consume en los pods vía `secretKeyRef`.

```bash
# Aplicar el Secret
kubectl apply -f k8s/secret.yaml

# Verificar que el Secret existe (el valor no se muestra en texto plano)
kubectl get secret inventario-secret
kubectl describe secret inventario-secret

# Verificar desde dentro del pod que la variable está inyectada
kubectl exec deployment/inventario-app -- env | grep API_KEY
# Salida esperada: API_KEY=mi-api-key-secreta-12345

# Verificar en /version que el Secret fue configurado (sin exponer el valor)
curl <URL>/version
# Respuesta: {..., "api_key_configured": true}

# Confirmar que la credencial NO está en texto plano en ningún archivo del repo:
grep -r "mi-api-key" . --include="*.js" --include="*.yaml" --include="*.yml" --include="*.env"
# No debe encontrar ninguna coincidencia
```

**¿Por qué esta solución es correcta?**
- La `API_KEY` nunca se escribe en `deployment.yaml` ni en ningún archivo `.env` versionado.
- En producción real, incluso `k8s/secret.yaml` se gestionaría con Sealed Secrets o External Secrets Operator (el archivo de este repo tiene solo un valor ficticio de demostración).
- El pod la recibe en tiempo de ejecución como variable de entorno, sin tocar el sistema de archivos del contenedor.

### Readiness con arranque lento

La variable `STARTUP_DELAY_SECONDS` hace que `/health` devuelva `503 Starting` durante los primeros N segundos, simulando una app que tarda en conectarse a una base de datos externa.

```bash
# El Deployment base ya tiene STARTUP_DELAY_SECONDS=15

# Verificar el comportamiento al arrancar un pod nuevo:
kubectl delete pod <nombre-de-un-pod>

# Observar en tiempo real: el pod pasa por "0/1 Running" (not ready) durante ~15s
kubectl get pods -w

# Durante esa ventana, curl al endpoint /health devuelve 503:
curl <URL>/health
# {"status":"starting","reason":"Arranque en progreso — 3.2s de 15s requeridos"}

# Después de los 15s, el pod entra en Ready y /health responde 200:
curl <URL>/health
# {"status":"ok"}

# Ver los eventos del pod (muestra cuántas veces falló el readinessProbe)
kubectl describe pod <nombre-del-pod> | grep -A 10 Events
```

**¿Qué pasaría si en vez de ajustar el probe se aumentara el número de réplicas?**

Aumentar réplicas no resuelve el problema: cada pod nuevo tardaría igualmente los 15s en estar listo. Kubernetes marcaría los nuevos pods como `0/1 Running` y no les enviaría tráfico hasta que superaran el readinessProbe. Si el probe estuviera mal configurado (por ejemplo, `initialDelaySeconds: 2` con `STARTUP_DELAY_SECONDS=15`), Kubernetes reportaría `Readiness probe failed` repetidamente y podría terminar el pod antes de que llegue a estar listo. El problema es de **configuración del probe**, no de **capacidad** — y más réplicas no lo solucionan.

### Escaneo de seguridad con Trivy (componente extra)

El workflow de CI agrega un paso entre el build y el push que escanea la imagen con [Trivy](https://github.com/aquasecurity/trivy-action). El paso usa `exit-code: '1'` e `ignore-unfixed: true`: **el pipeline falla** si encuentra vulnerabilidades CRITICAL con parche disponible, y la imagen **nunca se publica** en esa condición.

```yaml
# En .github/workflows/ci-cd.yml (ya incluido):
- name: Escanear imagen con Trivy (falla en CRITICAL)
  uses: aquasecurity/trivy-action@master
  with:
    image-ref: 'ghcr.io/redrovan/inventario-app:<sha>'
    exit-code: '1'
    ignore-unfixed: true
    severity: 'CRITICAL'
```

Si Trivy encuentra CVEs críticos con parche disponible, el step falla con código 1 y el job `build-push` se cancela — la imagen **nunca se publica** con vulnerabilidades críticas conocidas.

---

## Glosario de estrategias

### Rolling Update
Estrategia nativa de Kubernetes. Reemplaza pods de la versión antigua por pods de la versión nueva de forma gradual, controlada por `maxUnavailable` y `maxSurge`. Siempre hay una mezcla de versiones durante la actualización.

### Blue-Green
Dos Deployments independientes (blue = versión estable, green = versión nueva) corren en paralelo. El tráfico se corta de uno a otro cambiando el `selector` del Service. El corte es instantáneo y reversible. No hay mezcla de versiones.

### Canary
Dos Deployments con distintas versiones comparten un mismo selector de Service. El Service distribuye el tráfico proporcionalmente al número de réplicas de cada Deployment. Permite validar la versión nueva con una fracción real del tráfico de producción antes de promoverla completamente.

---

## Variables de entorno

| Variable | Por defecto | Para qué |
|---|---|---|
| `PORT` | `3000` | Puerto del servidor. |
| `APP_VERSION` | `v1` | Se muestra en `/version`. |
| `APP_COLOR` | `blue` | Color del encabezado — útil para distinguir versiones. |
| `SIMULATE_FAILURE` | `false` | Si `true`, `/health` responde siempre `500`. |
| `DB_PATH` | `./data/products.json` | Ruta del archivo de base de datos local. |
| `STARTUP_DELAY_SECONDS` | `0` | Segundos que `/health` responde `503` al arrancar (simula arranque lento). |
| `API_KEY` | *(vacío)* | Clave de API — debe inyectarse vía `secretKeyRef`, nunca en texto plano. |

---

## Endpoints

| Método y ruta | Qué hace |
|---|---|
| `GET /health` | Estado de salud: `200 ok`, `503 starting` (arranque lento), o `500 error`. |
| `GET /version` | Devuelve `version`, `color`, `hostname`, `api_key_configured`. |
| `GET /api/products` | Lista todos los productos. |
| `GET /api/products/:id` | Devuelve un producto por id. |
| `POST /api/products` | Crea un producto (`name`, `sku`, `stock`, `price`). |
| `PATCH /api/products/:id` | Actualiza campos de un producto. |
| `DELETE /api/products/:id` | Elimina un producto. |
| `GET /` | Sirve la interfaz web. |
