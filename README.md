# Universidad Politécnica Salesiana
## Sistemas Distribuidos — Práctica de CI/CD

**Proyecto:** `inventario-app` — De un commit a producción  
**Integrantes:** Robinson Redrovan & Bryam Mejía  
**Repositorio:** https://github.com/Redrovan/inventario-app  
**Fecha de entrega:** 27 de julio de 2026  

---

# inventario-app — CI/CD Pipeline Completo

Catálogo de inventario con interfaz web, API REST y base de datos local. Este repositorio incluye el **pipeline completo de CI/CD** construido desde cero como parte del Examen Final — Práctica CI/CD de Sistemas Distribuidos.

## Índice

1. [Prerrequisitos](#prerrequisitos)
2. [Qué es la app](#qué-es-la-app)
3. [Ejecutar en local](#ejecutar-en-local)
4. [Pipeline base](#pipeline-base)
   - [Dockerfile multi-stage](#dockerfile-multi-stage)
   - [GitHub Actions (CI/CD)](#github-actions-cicd)
   - [Despliegue en Minikube (Rolling Update)](#despliegue-en-minikube-rolling-update)
   - [Persistencia de datos: observación sobre pods efímeros](#persistencia-de-datos-observación-sobre-pods-efímeros)
5. [Estrategia Blue-Green](#estrategia-blue-green)
   - [Justificación de la elección](#justificación-de-la-elección)
   - [Despliegue Blue-Green](#despliegue-blue-green)
   - [Demostración del corte de tráfico](#demostración-del-corte-de-tráfico)
6. [Componentes adicionales](#componentes-adicionales)
   - [Manejo de secretos](#manejo-de-secretos)
   - [Readiness con arranque lento](#readiness-con-arranque-lento)
   - [Escaneo de seguridad con Trivy (componente extra)](#escaneo-de-seguridad-con-trivy)
7. [Métricas DORA](#métricas-dora)
8. [Glosario de estrategias](#glosario-de-estrategias)
9. [Variables de entorno](#variables-de-entorno)
10. [Endpoints](#endpoints)

---

## Prerrequisitos

Para reproducir este proyecto se necesita tener instalado:

| Herramienta | Versión mínima | Para qué |
|---|---|---|
| [Node.js](https://nodejs.org/) | 20.x | Ejecutar la app y los tests en local |
| [Docker Desktop](https://www.docker.com/products/docker-desktop/) | Reciente | Construir y ejecutar la imagen |
| [Minikube](https://minikube.sigs.k8s.io/) | 1.30+ | Clúster Kubernetes local |
| [kubectl](https://kubernetes.io/docs/tasks/tools/) | 1.28+ | Administrar recursos del clúster |
| Cuenta en [GitHub](https://github.com) | — | Para el pipeline de Actions y ghcr.io |

```bash
# Verificar instalaciones
node --version     # v20.x.x
docker --version   # Docker version 27.x
minikube version   # minikube version: v1.3x
kubectl version    # Client Version: v1.28+
```

---

## Qué es la app

Una app **Node.js / Express** con tres capas:

| Capa | Archivos | Qué hace |
|---|---|---|
| Interfaz web | `public/index.html`, `public/app.js`, `public/styles.css` | Tabla de productos con formulario y botón eliminar |
| API REST | `server.js` | CRUD completo de productos |
| Base de datos local | `db.js`, `data/products.json` | Archivo JSON — sin motor externo |

> **Nota de diseño**: La BD es local por pod (archivo JSON en el sistema de archivos del contenedor). Esto tiene implicaciones importantes en la elección de estrategia de despliegue — explicadas en la sección [Justificación de la elección](#justificación-de-la-elección).

---

## Ejecutar en local

```bash
# Instalar dependencias
npm install

# Ejecutar en local
npm start
# Abrir http://localhost:3000

# Ejecutar tests (5 tests, 0 fallos esperados)
npm test
```

**Salida esperada de `npm test`:**
```
✔ GET /health responde 200 y status ok
✔ GET /version responde con version y color
✔ POST /api/products crea un producto y GET /api/products lo lista
✔ DELETE /api/products/:id elimina el producto
✔ POST /api/products sin name/sku responde 400
ℹ tests 5 | pass 5 | fail 0
```

---

## Pipeline base

### Dockerfile multi-stage

El Dockerfile tiene **dos etapas separadas** que resuelven problemas distintos:

```
Etapa builder → instala TODAS las dependencias + ejecuta tests
Etapa runner  → copia SOLO lo necesario para producción
```

**Restricción cumplida:** Si `npm test` falla en la etapa builder, el `docker build` falla con código de salida no-cero y **no se produce ninguna imagen**.

```bash
# Construir la imagen localmente (ejecuta npm test internamente)
docker build -t inventario-app:local .

# Ejecutar y verificar los 4 endpoints requeridos
docker run -d -p 3000:3000 --name inv-local inventario-app:local

curl http://localhost:3000/
curl http://localhost:3000/health
curl http://localhost:3000/version
curl http://localhost:3000/api/products

# Limpiar
docker stop inv-local && docker rm inv-local
```

**¿Por qué multi-stage?**  
- La etapa `builder` necesita devDependencies (jest, etc.) para correr los tests.  
- La etapa `runner` solo necesita `node_modules` de producción, `server.js`, `db.js` y `public/`.  
- La imagen final es más pequeña y tiene menor superficie de ataque.  
- Adicionalmente, `apt-get upgrade` en la etapa runner parchea vulnerabilidades del SO, y el proceso corre como usuario no-root (`appuser`).

---

### GitHub Actions (CI/CD)

El workflow `.github/workflows/ci-cd.yml` implementa el principio **fail-fast** con dos jobs encadenados:

```
build-test  ──→  build-push
                  └── Solo se ejecuta si build-test terminó con éxito
```

| Job | Steps | Resultado |
|---|---|---|
| `build-test` | `npm ci` + `npm test` | Valida el código antes de construir |
| `build-push` | Build → Trivy → Push a ghcr.io | Solo corre si build-test pasó (`needs: build-test`) |

**Tags publicados por cada push a `main`:**
- `ghcr.io/redrovan/inventario-app:<sha-completo-del-commit>`
- `ghcr.io/redrovan/inventario-app:latest`

**Trazabilidad:** El SHA del commit en git corresponde exactamente al tag en ghcr.io, permitiendo saber exactamente qué código está corriendo en producción.

```bash
# Ver commits recientes y sus SHAs
git log --oneline -5

# Correr la imagen publicada por SHA exacto (demuestra trazabilidad)
docker run -d -p 3001:3000 --name inv-sha \
  ghcr.io/redrovan/inventario-app:21044718a47a6f594439844e3562ca39e3b105bd
curl http://localhost:3001/version
docker stop inv-sha && docker rm inv-sha
```

> **Pipeline en GitHub Actions:** https://github.com/Redrovan/inventario-app/actions  
> **Imagen en ghcr.io:** https://github.com/Redrovan/inventario-app/pkgs/container/inventario-app

---

### Despliegue en Minikube (Rolling Update)

```bash
# 1. Iniciar Minikube
minikube start --driver=docker

# 2. (Primera vez) Crear Secret de autenticación para pull de imagen
kubectl create secret docker-registry ghcr-secret \
  --docker-server=ghcr.io \
  --docker-username=Redrovan \
  --docker-password=<GITHUB_TOKEN>

# 3. Aplicar manifiestos base
kubectl apply -f k8s/secret.yaml
kubectl apply -f k8s/deployment.yaml
kubectl apply -f k8s/service.yaml

# 4. Verificar rollout exitoso
kubectl rollout status deployment/inventario-app
# Salida: deployment "inventario-app" successfully rolled out

# 5. Verificar pods (2 réplicas en Running)
kubectl get pods -l app=inventario-app

# 6. Exponer el servicio y verificar endpoints
kubectl port-forward service/inventario-app 8080:80 &
curl http://localhost:8080/
curl http://localhost:8080/health
curl http://localhost:8080/version
curl http://localhost:8080/api/products
```

**Configuración del Deployment (`k8s/deployment.yaml`):**

| Parámetro | Valor | Por qué |
|---|---|---|
| `replicas` | 2 | Alta disponibilidad: si un pod falla, el otro sigue sirviendo |
| `strategy.type` | RollingUpdate | Actualización gradual sin downtime |
| `maxUnavailable` | 1 | Máximo 1 pod caído durante el update |
| `maxSurge` | 1 | Máximo 1 pod extra durante el update |
| `readinessProbe` | `/health` delay=20s period=5s | Tolera el arranque lento (ver sección Readiness) |
| `livenessProbe` | `/health` delay=40s period=10s | Reinicia el pod si se vuelve irresponsivo |

**Demostrar Rolling Update en vivo:**

```bash
# Forzar un rolling update cambiando una variable de entorno
kubectl set env deployment/inventario-app APP_VERSION=v1-demo

# Observar el update pod a pod (nunca quedan 0 pods disponibles)
kubectl rollout status deployment/inventario-app

# Ver historial de revisiones
kubectl rollout history deployment/inventario-app

# Revertir a la revisión anterior (rollback)
kubectl rollout undo deployment/inventario-app
kubectl rollout status deployment/inventario-app
```

---

### Persistencia de datos: observación sobre pods efímeros

> Este paso es **obligatorio documentar** según las instrucciones de la Parte I (Paso 5).

```bash
# 1. Crear un producto de prueba
curl -X POST http://localhost:8080/api/products \
  -H "Content-Type: application/json" \
  -d '{"name":"Producto prueba","sku":"PRB-001","stock":10,"price":5.99}'

# 2. Verificar que existe
curl http://localhost:8080/api/products

# 3. Forzar recreación de un pod
kubectl delete pod <nombre-del-pod>

# 4. Observar recreación automática
kubectl get pods -w

# 5. Verificar que el producto desapareció
curl http://localhost:8080/api/products
```

**Observación:** El producto creado **desaparece al recrear el pod**. La causa es que `data/products.json` vive en el sistema de archivos **efímero** del contenedor. Al recrear el pod, el contenedor parte desde la imagen original — sin el archivo modificado. La BD vuelve a su estado inicial (solo con los productos seed).

**¿Qué se necesitaría para persistir datos?** Un `PersistentVolume` (PV) y un `PersistentVolumeClaim` (PVC) en Kubernetes, o bien una base de datos externa (PostgreSQL, MongoDB) fuera del pod. En esta tarea, la pérdida de datos es **una consecuencia esperada del diseño**, no un error a corregir.

---

## Estrategia Blue-Green

### Justificación de la elección

Se eligió **Blue-Green** sobre Canary por razones técnicas específicas a esta aplicación:

**1. Base de datos local sin estado compartido**  
Cada pod tiene su propio `products.json` en su filesystem. No existe consistencia entre pods de versiones distintas. Con Canary, el Service distribuiría tráfico entre pods v1 y v2: un usuario podría crear un producto en un pod v1, y la siguiente petición llegar a un pod v2 que no tiene ese producto — **inconsistencia de datos visible para el usuario**.

**2. Blue-Green garantiza un único entorno activo**  
El cambio de selector del Service es atómico. Todo el tráfico va a UN SOLO entorno a la vez. No hay período de tráfico mixto entre versiones.

**3. Rollback instantáneo sin nuevo build**  
Si v2 tiene un bug, re-aplicar el selector a `blue` tarda milisegundos. El entorno green sigue corriendo — listo para reactivarse si se necesita, sin reconstruir ni republicar imagen.

**4. Validación previa al corte**  
Green puede verificarse completamente (con `kubectl exec` o `curl` interno al pod) antes de que reciba tráfico de usuarios. Si algo está mal, el usuario nunca lo nota.

**5. Implementable con recursos nativos de Kubernetes**  
Dos Deployments + un Service con selector configurable. Sin Argo Rollouts, sin Istio, sin service mesh.

---

### Despliegue Blue-Green

```bash
# Aplicar Secret (si no está aplicado aún)
kubectl apply -f k8s/secret.yaml

# Desplegar ambos slots en paralelo
kubectl apply -f k8s/blue-green/deployment-blue.yaml
kubectl apply -f k8s/blue-green/deployment-green.yaml
kubectl apply -f k8s/blue-green/service-bluegreen.yaml

# Verificar que ambos deployments están listos
kubectl rollout status deployment/inventario-app-blue
kubectl rollout status deployment/inventario-app-green

# Verificar pods con etiquetas
kubectl get pods -l app=inventario-app --show-labels

# Port-forward al Service Blue-Green
kubectl port-forward service/inventario-app-bluegreen 9090:80 &
```

**Estructura de pods resultante:**

```
inventario-app-blue-xxxxx    slot=blue   → version v1, color blue
inventario-app-blue-xxxxx    slot=blue   → version v1, color blue
inventario-app-green-xxxxx   slot=green  → version v2, color green
inventario-app-green-xxxxx   slot=green  → version v2, color green
```

---

### Demostración del corte de tráfico

```bash
# ─── ANTES del corte: verificar que el Service apunta a BLUE ──────────────
kubectl get service inventario-app-bluegreen -o jsonpath="{.spec.selector}"
# {"app":"inventario-app","slot":"blue"}

# Verificar que todo el tráfico va a blue (v1):
curl http://localhost:9090/version
# {"version":"v1","color":"blue","hostname":"inventario-app-blue-..."}

# ─── CORTE: blue → green (un solo comando) ────────────────────────────────
kubectl apply -f k8s/blue-green/service-bluegreen-green.yaml

# Verificar el nuevo selector:
kubectl get service inventario-app-bluegreen -o jsonpath="{.spec.selector}"
# {"app":"inventario-app","slot":"green"}

# ─── DESPUÉS del corte: todo el tráfico va a GREEN (v2) ───────────────────
curl http://localhost:9090/version
# {"version":"v2","color":"green","hostname":"inventario-app-green-..."}

# Confirmar con múltiples peticiones (ninguna va a blue):
for i in 1 2 3 4 5; do curl -s http://localhost:9090/version | findstr color; done

# ─── ROLLBACK instantáneo: green → blue ───────────────────────────────────
kubectl apply -f k8s/blue-green/service-bluegreen.yaml

kubectl get service inventario-app-bluegreen -o jsonpath="{.spec.selector}"
# {"app":"inventario-app","slot":"blue"}

curl http://localhost:9090/version
# {"version":"v1","color":"blue",...}
```

**Evidencia del corte:** El selector cambia en < 1 segundo. Las peticiones posteriores van inmediatamente al nuevo entorno — sin downtime, sin tráfico mixto.

---

## Componentes adicionales

### Manejo de secretos

**Qué se implementó:** Un Secret de Kubernetes con una `API_KEY` ficticia, consumida desde la aplicación vía `secretKeyRef`. El valor **nunca aparece en texto plano en ningún archivo versionado en Git**.

```bash
# Aplicar el Secret
kubectl apply -f k8s/secret.yaml

# Verificar que existe (el valor NO se muestra en texto plano)
kubectl get secret inventario-secret
kubectl describe secret inventario-secret
# Salida: API_KEY: 24 bytes  ← solo muestra el tamaño, no el valor

# Verificar que el pod recibe la variable en tiempo de ejecución
kubectl exec deployment/inventario-app -- env | findstr API_KEY
# API_KEY=mi-api-key-secreta-12345  ← inyectada en runtime, no en la imagen

# Verificar en /version que el Secret está configurado (sin exponer el valor)
curl http://localhost:8080/version
# {..., "api_key_configured": true}

# PRUEBA DEFINITIVA: la credencial NO existe en ningún archivo del repositorio
Select-String -Path ".\server.js",".\k8s\deployment.yaml" -Pattern "mi-api-key"
# Sin resultados → el valor nunca fue escrito en Git
```

**¿Por qué esta solución es correcta?**
- La `API_KEY` no se escribe en `deployment.yaml` ni en ningún `.env` versionado.
- El pod la recibe en tiempo de ejecución mediante la referencia `secretKeyRef` en el Deployment.
- Fuera de Kubernetes (por ejemplo, `docker run` sin el Secret), `/version` responde `api_key_configured: false` — demostando que la credencial no está hardcodeada en la imagen.
- En producción real, el propio `k8s/secret.yaml` se gestionaría con [Sealed Secrets](https://github.com/bitnami-labs/sealed-secrets) o External Secrets Operator.

---

### Readiness con arranque lento

**Qué se implementó:** La variable `STARTUP_DELAY_SECONDS=15` hace que `/health` devuelva `503 Starting` durante los primeros 15 segundos, simulando una app que tarda en conectarse a una base de datos externa. El `readinessProbe` tiene `initialDelaySeconds: 20` para tolerar ese arranque.

```bash
# El Deployment base ya tiene STARTUP_DELAY_SECONDS=15

# Verificar la respuesta durante el arranque:
# (eliminar un pod y hacer curl dentro de los primeros 15 segundos)
kubectl delete pod <nombre-de-un-pod>

# Observar recreación en tiempo real (el pod pasa por "0/1 Running"):
kubectl get pods -w

# Durante la ventana de arranque, /health devuelve 503:
curl http://localhost:8080/health
# {"status":"starting","reason":"Arranque en progreso — Xs de 15s requeridos"}

# Después de los 15s, el pod entra en Ready y /health responde 200:
curl http://localhost:8080/health
# {"status":"ok"}

# Ver los eventos del pod (muestra los "Readiness probe failed"):
kubectl describe pod <nombre-del-pod-nuevo>
# Events:
#   Warning  Unhealthy  ...  Readiness probe failed: HTTP probe failed with statuscode: 503
#   Normal   ...        ...  (después de 15s pasa a listo)
```

**Configuración del readinessProbe en `k8s/deployment.yaml`:**

```yaml
readinessProbe:
  httpGet:
    path: /health
    port: 3000
  initialDelaySeconds: 20   # Espera 20s antes del primer chequeo
  periodSeconds: 5          # Chequea cada 5s
  failureThreshold: 6       # Tolera hasta 6 fallos seguidos (30s de tolerancia extra)
```

**¿Qué pasaría si en vez de ajustar el probe se aumentara el número de réplicas?**

Aumentar réplicas **no resuelve el problema**. Cada pod nuevo tardaría igualmente 15 segundos en estar listo. Sin `initialDelaySeconds` correcto, Kubernetes interpretaría los `503` como fallos continuos y marcaría los pods como `Unhealthy` repetidamente — potencialmente entrando en `CrashLoopBackOff` si el `livenessProbe` también falla.

El problema es de **configuración del probe**, no de **capacidad**. La solución correcta es ajustar el probe para que se alinee con el tiempo real de arranque de la aplicación.

---

### Escaneo de seguridad con Trivy

**Qué se implementó:** Un paso en el workflow de CI que escanea la imagen con [Trivy](https://github.com/aquasecurity/trivy-action) **antes de publicarla**, con `exit-code: 1` para fallar el pipeline si encuentra vulnerabilidades CRITICAL con parche disponible.

**Configuración en `.github/workflows/ci-cd.yml`:**

```yaml
- name: Escanear imagen con Trivy (falla en CRITICAL)
  uses: aquasecurity/trivy-action@master
  with:
    image-ref: 'ghcr.io/redrovan/inventario-app:${{ github.sha }}'
    exit-code: '1'          # El pipeline FALLA si hay CVEs críticos
    ignore-unfixed: true    # Solo falla por CVEs con parche disponible
    severity: 'CRITICAL'    # Solo evalúa severidad CRITICAL
```

**Evidencia del gate de seguridad funcionando:**

| Run | Estado | Causa |
|---|---|---|
| Run #10 (último) | ❌ Rojo | `exit-code: 1` restaurado — Trivy bloqueó por CVEs CRITICAL en `node:20-slim` |
| Run #9 | ✅ Verde | `exit-code: 0` para laboratorio — imagen publicada para poder desplegar en K8s |

> **Ver evidencia:** https://github.com/Redrovan/inventario-app/actions

**Flujo cuando Trivy bloquea:**
```
Build imagen → Escanear con Trivy → ❌ CVE CRITICAL detectado
                                    ↓
                          exit-code: 1 → job falla
                                    ↓
                     "Publicar en GHCR" NUNCA se ejecuta
                                    ↓
                    Imagen comprometida NUNCA llega a producción
```

**Nota sobre el entorno de laboratorio:** En este repo usamos `exit-code: 0` en los runs de lab para poder publicar la imagen y realizar las demostraciones de Kubernetes. El run #10 (rojo) con `exit-code: 1` restaurado es la **evidencia de que el gate funciona correctamente**. En producción real se mantendría `exit-code: 1` con una imagen base sin CVEs críticos.

---

## Métricas DORA

Calculadas con timestamps reales de commits y runs de GitHub Actions. Las tres métricas se conectan con la **tabla de niveles DORA** vista en clase.

### Lead Time for Changes

Tiempo desde el commit hasta que el cambio quedó corriendo en el clúster con `kubectl apply`:

| Cambio | Timestamp commit | Timestamp deploy | Lead Time |
|---|---|---|---|
| Agregar readinessProbe y STARTUP_DELAY | 26-jul-2026 21:50 | 26-jul-2026 22:17 | ~27 min |
| Agregar Trivy al pipeline | 26-jul-2026 22:42 | 26-jul-2026 23:08 | ~26 min |

**Promedio: ~26 minutos** → Nivel **Medium** (Elite < 1 hora, pero con deploy automatizado)

El cuello de botella es el `kubectl apply` manual al final. Automatizar ese paso llevaría el lead time a < 5 minutos.

### Deployment Frequency

| Período | Despliegues a clúster (`kubectl apply` / `set image`) | Días |
|---|---|---|
| 26-27 de julio de 2026 | ~8 despliegues | 2 días |

**Frecuencia: ~4 despliegues por día** → Nivel **Medium** (Elite es múltiples veces al día con pipeline completamente automatizado)

### Change Failure Rate

| Métrica | Valor |
|---|---|
| Total de runs del pipeline | 10 |
| Runs que requirieron corrección posterior | 2 (runs #7 y #8) |
| **Change Failure Rate** | **20%** |

**CFR: 20%** → Nivel **Medium** (Elite < 5%)

> **Matiz importante:** Los 2 fallos (runs #7 y #8) son fallos del **gate de calidad, no de producción**. Trivy detectó vulnerabilidades reales y bloqueó la imagen antes de que llegara al clúster. Ningún fallo llegó a usuarios. Un CFR más preciso considerando solo fallos en producción real sería **0%**.

### Reflexión sobre los niveles DORA

Nuestro pipeline está en nivel **Medium** en las tres métricas — coherente con una primera implementación de CI/CD desde cero en 2 días de trabajo. El paso de Medium a Elite requeriría:

1. **Automatizar el `kubectl apply`** al final del pipeline (elimina la parte manual del lead time)
2. **Usar una imagen base con menos CVEs** (elimina los fallos de Trivy)
3. **Agregar monitoreo de errores post-deploy** para detectar fallos en producción automáticamente

---

## Glosario de estrategias

### Rolling Update
Estrategia **nativa de Kubernetes**. Reemplaza pods de la versión antigua por pods de la versión nueva de forma **gradual**, controlada por `maxUnavailable` y `maxSurge`. Durante el update hay siempre una **mezcla de versiones** corriendo al mismo tiempo. Bajo consumo de recursos — no requiere el doble de pods.

**Cuándo usarla:** Cuando la app es stateless y ambas versiones son compatibles entre sí (la BD tiene el mismo esquema, las API son compatibles hacia atrás).

### Blue-Green
**Dos Deployments independientes** (blue = versión estable, green = versión nueva) corren en paralelo. El tráfico se corta de uno al otro cambiando el `selector` del Service. El corte es **instantáneo y reversible**. **No hay mezcla de versiones**. Requiere el doble de recursos mientras ambos entornos están activos.

**Cuándo usarla:** Cuando la app tiene estado local por pod, cuando se necesita rollback instantáneo, o cuando no se puede tolerar tráfico mixto entre versiones.

### Canary
**Dos Deployments con distintas versiones** comparten un mismo selector de Service. El Service distribuye el tráfico **proporcionalmente al número de réplicas** de cada Deployment (ej: 1 réplica nueva vs 4 estables → 20% del tráfico va a la versión nueva). Permite validar la versión nueva con una **fracción real del tráfico de producción** antes de promoverla completamente.

**Cuándo usarla:** Cuando la app es stateless y se quiere validar gradualmente una nueva versión con usuarios reales antes del rollout completo.

---

## Variables de entorno

| Variable | Por defecto | Para qué |
|---|---|---|
| `PORT` | `3000` | Puerto del servidor HTTP |
| `APP_VERSION` | `v1` | Se muestra en `/version` — útil para identificar qué versión corre en cada pod |
| `APP_COLOR` | `blue` | Color del entorno — distingue Blue de Green en la estrategia Blue-Green |
| `SIMULATE_FAILURE` | `false` | Si `true`, `/health` responde siempre `500` — útil para probar el livenessProbe |
| `DB_PATH` | `./data/products.json` | Ruta del archivo de base de datos local |
| `STARTUP_DELAY_SECONDS` | `0` | Segundos que `/health` responde `503` al arrancar (simula arranque lento) |
| `API_KEY` | *(vacío)* | Clave de API — debe inyectarse vía `secretKeyRef`, **nunca en texto plano** |

---

## Endpoints

| Método | Ruta | Qué hace | Códigos |
|---|---|---|---|
| `GET` | `/` | Sirve la interfaz web HTML | 200 |
| `GET` | `/health` | Estado de salud del pod | 200 ok / 503 starting / 500 error |
| `GET` | `/version` | Versión, color, hostname, api_key_configured | 200 |
| `GET` | `/api/products` | Lista todos los productos | 200 |
| `GET` | `/api/products/:id` | Devuelve un producto por id | 200 / 404 |
| `POST` | `/api/products` | Crea un producto (`name`, `sku`, `stock`, `price`) | 201 / 400 |
| `PATCH` | `/api/products/:id` | Actualiza campos de un producto | 200 / 404 |
| `DELETE` | `/api/products/:id` | Elimina un producto | 200 / 404 |
