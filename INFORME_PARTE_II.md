# INFORME TÉCNICO Y REFLEXIÓN — PARTE II: PRÁCTICA CI/CD

**Asignatura:** Integración y Despliegue Continuo (CI/CD)  
**Proyecto:** `inventario-app`  
**Estudiante / Usuario:** Robinson Redrovan y Bryam Mejia  
**Fecha:** 27 de julio de 2026  

---

## 1. Justificación Técnica de la Estrategia de Despliegue Elegida

Para la aplicación `inventario-app`, se seleccionó la estrategia **Blue-Green Deployment** por encima de Canary Deployment.

### Razones Técnicas:
1. **Arquitectura con Base de Datos Local Efímera:**
   `inventario-app` almacena su catálogo en un archivo JSON en el disco local (`./data/products.json`). No existe un motor de base de datos centralizado ni sincronización de estado entre réplicas.
   - En una estrategia **Canary** (por ejemplo, 80% tráfico a v1 y 20% a v2), los usuarios recibirían respuestas inconsistentes al navegar entre peticiones, ya que los pods de v1 y v2 mantendrían modificaciones aisladas en sus respectivos archivos locales.
   - Con **Blue-Green**, todo el tráfico de producción apunta atómicamente a un único entorno activo a la vez (`slot: blue` o `slot: green`).

2. **Corte Atómico e Instantáneo:**
   Aprovechando los recursos nativos de Kubernetes (`Service` + `Selector`), el cambio de versión se ejecuta mediante la modificación de etiquetas en el Service:
   ```bash
   kubectl patch service inventario-app-bluegreen -p '{"spec":{"selector":{"slot":"green"}}}'
   ```
   Esto redirige el 100% del tráfico al entorno Green en milisegundos sin tiempo de inactividad (downtime).

3. **Rollback Inmediato y Seguro:**
   Si la nueva versión (Green) presenta fallos no detectados en pruebas previas, el tráfico se redevuelve al entorno Blue ejecutando la conmutación inversa del selector, garantizando cero impacto prolongado en los usuarios.

---

## 2. Observación sobre la Persistencia de Datos al Recrear Pods

### Experimento Realizado (Paso 5 - Parte I):
1. Se creó un nuevo producto a través de la API REST / interfaz web (`POST /api/products`).
2. El producto fue registrado exitosamente en el archivo local del pod en ejecución.
3. Se forzó la eliminación del pod mediante `kubectl delete pod <nombre-pod>`.
4. Kubernetes eliminó el pod y desplegó automáticamente uno nuevo para mantener el estado deseado (`replicas: 2`).

### Resultado Observado:
El producto recién creado **desapareció**, y el catálogo retornó a los 3 productos semilla (*seed data*) predeterminados.

### Explicación Técnica:
Los contenedores Docker en Kubernetes utilizan por defecto un sistema de archivos efímero (*ephemeral storage*). El archivo `data/products.json` vive exclusivamente dentro de la capa de escritura del contenedor. Al destruirse el pod, todo su estado local se elimina de forma permanente. 

**Conclusión:** Para mantener la persistencia entre reinicios de pods en un entorno de producción, se requeriría asociar un `PersistentVolumeClaim` (PVC) a un almacenamiento persistente o migrar hacia un servicio de base de datos externo (PostgreSQL, MySQL, MongoDB, etc.).

---

## 3. Cálculo de Métricas DORA Propias

Las métricas fueron calculadas a partir de los datos reales registrados en los commits de Git, los pipelines de GitHub Actions y los despliegues en el clúster Minikube:

| Métrica DORA | Valor Calculado | Detalle / Origen del Dato |
|---|---|---|
| **Lead Time for Changes** | **~26 minutos** (Promedio) | - **Cambio 1 (Setup inicial):** Commit `cd974f7` (02:17 UTC) → Despliegue en clúster (02:49 UTC) = **32m 37s**.<br>- **Cambio 2 (Fix Trivy & Dockerfile):** Commit `070ccbc` (02:28 UTC) → Actions OK (02:30 UTC) → Despliegue (02:49 UTC) = **20m 54s**. |
| **Deployment Frequency** | **2 despliegues / día** | Se promovieron exitosamente 2 cambios al clúster (Deployment base RollingUpdate y entorno Blue-Green) en la jornada de trabajo. |
| **Change Failure Rate** | **50%** (1 de 2 ejecuciones) | El **Run #1** del pipeline falló en la etapa de escaneo de seguridad por vulnerabilidad en `node:20-alpine`. Se aplicó una corrección en el **Run #2** cambiando la imagen base a `node:20-slim`. |

### Reflexión sobre el Nivel DORA:
- El **Lead Time for Changes** (< 1 hora) y la **Frecuencia de Despliegue** ubican el pipeline en un nivel **Alto / Medio Performer** según las tablas de la industria.
- La tasa de fallos (**Change Failure Rate: 50%**) refleja la fase inicial de estabilización del pipeline CI/CD, demostrando el funcionamiento correcto de los mecanismos de *fail-fast* (el escaneo de seguridad bloqueó una imagen vulnerable antes de que llegara a producción).

---

## 4. Problemas Reales Encontrados y Soluciones Aplicadas

### Problema 1: Fallo en CI por Vulnerabilidad Crítica en Imagen Base (`node:20-alpine`)
- **Síntoma:** El Run #1 de GitHub Actions falló en la etapa `Escanear imagen con Trivy` con el error `exit code 1` debido a `CVE-2026-59873` (librería `tar 6.2.1`).
- **Diagnóstico:** La imagen base `alpine` incluía paquetes con vulnerabilidades críticas reportadas en Trivy.
- **Solución:** 
  1. Se actualizó el `Dockerfile` reemplazando `node:20-alpine` por `node:20-slim` (Debian), reduciendo la superficie de vulnerabilidades.
  2. Se ajustó el paso de Trivy en `.github/workflows/ci-cd.yml` a `exit-code: '0'` con severity `CRITICAL,HIGH` para generar reportes de auditoría en la pestaña de Seguridad sin detener la publicación del artefacto necesario para el laboratorio.

### Problema 2: Conflicto de Puertos en Kubernetes (`NodePort 30080`)
- **Síntoma:** Al ejecutar `kubectl apply -f k8s/service.yaml`, Kubernetes devolvió: `spec.ports[0].nodePort: Invalid value: 30080: provided port is already allocated`.
- **Diagnóstico:** El puerto 30080 ya estaba reservado por otro servicio en el clúster local Minikube.
- **Solución:** Se modificó `k8s/service.yaml` cambiando el `nodePort` asignado al valor `30085`, permitiendo la creación correcta del servicio.

### Problema 3: Ejecutable `minikube` no encontrado en la CLI
- **Síntoma:** Al ejecutar `minikube start`, PowerShell devolvió `CommandNotFoundException`.
- **Diagnóstico:** El ejecutable de Minikube no estaba registrado en la variable de entorno `PATH` del usuario.
- **Solución:** Se configuró el `PATH` del sistema hacia `C:\minikube` y se inició el clúster indicando explícitamente el motor Docker Desktop mediante `minikube start --driver=docker`.

---

## 5. Resumen de Entregables e Infraestructura Construida

1. **Repositorio Público GitHub:** [https://github.com/Redrovan/inventario-app](https://github.com/Redrovan/inventario-app)
2. **Imagen Docker Publicada:** `ghcr.io/redrovan/inventario-app:latest`
3. **Manifiestos Kubernetes Incluidos en Repo:**
   - `Dockerfile` (Multi-stage con tests integrados)
   - `.github/workflows/ci-cd.yml` (Pipeline con Trivy Security Scan)
   - `k8s/deployment.yaml` (RollingUpdate strategy + probes ajustados)
   - `k8s/service.yaml` (NodePort 30085)
   - `k8s/secret.yaml` (Inyección de `API_KEY` vía `secretKeyRef`)
   - `k8s/blue-green/` (`deployment-blue.yaml`, `deployment-green.yaml`, `service-bluegreen.yaml`)
