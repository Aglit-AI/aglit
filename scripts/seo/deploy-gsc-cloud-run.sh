#!/usr/bin/env bash
set -euo pipefail

usage() {
  cat <<'EOF'
Deploy Google Search Console daily reporting on GCP using Cloud Run Jobs + Cloud Scheduler.

Usage:
  scripts/seo/deploy-gsc-cloud-run.sh [options]

Options:
  --project-id <id>                  GCP project ID (default: gcloud core/project)
  --region <region>                  Cloud Run region (default: us-central1)
  --scheduler-location <location>    Cloud Scheduler location (default: region)
  --site-url <value>                 GSC property (default: sc-domain:aglit.ai)
  --schedule <cron>                  Scheduler cron expression (default: 0 14 * * *)
  --time-zone <tz>                   Scheduler timezone (default: Etc/UTC)
  --days <1-90>                      Report window (default: 7)
  --min-impressions <n>              Min impressions filter (default: 20)
  --low-ctr-threshold <0-1>          Low CTR threshold (default: 0.03)
  --top <n>                          Top rows in summary (default: 10)
  --max-low-ctr-pages <n>            Optional deploy gate threshold
  --max-low-ctr-impressions <n>      Optional deploy gate threshold
  --job-name <name>                  Cloud Run Job name (default: seo-gsc-daily-report)
  --scheduler-job-name <name>        Scheduler job name (default: seo-gsc-daily-report-daily)
  --artifact-repo <name>             Artifact Registry repo (default: seo-jobs)
  --image-name <name>                Artifact image name (default: gsc-daily-report)
  --runtime-sa-name <name>           Runtime service account name (default: seo-gsc-reporter)
  --scheduler-sa-name <name>         Scheduler service account name (default: seo-gsc-scheduler)
  --skip-test-run                    Skip immediate test execution after deploy
  --dry-run                          Print actions without executing
  -h, --help                         Show this help

Notes:
  1) This deploy uses Cloud Run's metadata service account auth by default (no JSON key required).
  2) Add the runtime service account email as a user/owner in Google Search Console for your property.
EOF
}

PROJECT_ID="$(gcloud config get-value core/project 2>/dev/null || true)"
REGION="us-central1"
SCHEDULER_LOCATION=""
SITE_URL="sc-domain:aglit.ai"
SCHEDULE="0 14 * * *"
TIME_ZONE="Etc/UTC"
DAYS="7"
MIN_IMPRESSIONS="20"
LOW_CTR_THRESHOLD="0.03"
TOP_LIMIT="10"
MAX_LOW_CTR_PAGES=""
MAX_LOW_CTR_IMPRESSIONS=""
JOB_NAME="seo-gsc-daily-report"
SCHEDULER_JOB_NAME="seo-gsc-daily-report-daily"
ARTIFACT_REPO="seo-jobs"
IMAGE_NAME="gsc-daily-report"
RUNTIME_SA_NAME="seo-gsc-reporter"
SCHEDULER_SA_NAME="seo-gsc-scheduler"
SKIP_TEST_RUN=0
DRY_RUN=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --project-id)
      PROJECT_ID="$2"
      shift 2
      ;;
    --region)
      REGION="$2"
      shift 2
      ;;
    --scheduler-location)
      SCHEDULER_LOCATION="$2"
      shift 2
      ;;
    --site-url)
      SITE_URL="$2"
      shift 2
      ;;
    --schedule)
      SCHEDULE="$2"
      shift 2
      ;;
    --time-zone)
      TIME_ZONE="$2"
      shift 2
      ;;
    --days)
      DAYS="$2"
      shift 2
      ;;
    --min-impressions)
      MIN_IMPRESSIONS="$2"
      shift 2
      ;;
    --low-ctr-threshold)
      LOW_CTR_THRESHOLD="$2"
      shift 2
      ;;
    --top)
      TOP_LIMIT="$2"
      shift 2
      ;;
    --max-low-ctr-pages)
      MAX_LOW_CTR_PAGES="$2"
      shift 2
      ;;
    --max-low-ctr-impressions)
      MAX_LOW_CTR_IMPRESSIONS="$2"
      shift 2
      ;;
    --job-name)
      JOB_NAME="$2"
      shift 2
      ;;
    --scheduler-job-name)
      SCHEDULER_JOB_NAME="$2"
      shift 2
      ;;
    --artifact-repo)
      ARTIFACT_REPO="$2"
      shift 2
      ;;
    --image-name)
      IMAGE_NAME="$2"
      shift 2
      ;;
    --runtime-sa-name)
      RUNTIME_SA_NAME="$2"
      shift 2
      ;;
    --scheduler-sa-name)
      SCHEDULER_SA_NAME="$2"
      shift 2
      ;;
    --skip-test-run)
      SKIP_TEST_RUN=1
      shift
      ;;
    --dry-run)
      DRY_RUN=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown argument: $1" >&2
      usage
      exit 1
      ;;
  esac
done

if [[ -z "${PROJECT_ID}" ]]; then
  echo "Missing GCP project. Set --project-id or run gcloud config set project <id>." >&2
  exit 1
fi

if [[ -z "${SCHEDULER_LOCATION}" ]]; then
  SCHEDULER_LOCATION="${REGION}"
fi

IMAGE_URI="${REGION}-docker.pkg.dev/${PROJECT_ID}/${ARTIFACT_REPO}/${IMAGE_NAME}:latest"
RUNTIME_SA_EMAIL="${RUNTIME_SA_NAME}@${PROJECT_ID}.iam.gserviceaccount.com"
SCHEDULER_SA_EMAIL="${SCHEDULER_SA_NAME}@${PROJECT_ID}.iam.gserviceaccount.com"
RUN_JOB_URI="https://run.googleapis.com/v2/projects/${PROJECT_ID}/locations/${REGION}/jobs/${JOB_NAME}:run"

run_cmd() {
  echo "+ $*"
  if [[ "${DRY_RUN}" -eq 0 ]]; then
    "$@"
  fi
}

PROJECT_NUMBER="$(gcloud projects describe "${PROJECT_ID}" --format='value(projectNumber)')"
COMPUTE_SA_EMAIL="${PROJECT_NUMBER}-compute@developer.gserviceaccount.com"
CLOUD_BUILD_SA_EMAIL="${PROJECT_NUMBER}@cloudbuild.gserviceaccount.com"

ensure_project_binding() {
  local member="$1"
  local role="$2"
  run_cmd gcloud projects add-iam-policy-binding "${PROJECT_ID}" \
    --member "${member}" \
    --role "${role}" \
    --quiet
}

BUILD_CONTEXT=""
cleanup() {
  if [[ -n "${BUILD_CONTEXT}" && -d "${BUILD_CONTEXT}" ]]; then
    rm -rf "${BUILD_CONTEXT}"
  fi
}
trap cleanup EXIT

ensure_service_account() {
  local sa_name="$1"
  local display_name="$2"
  local sa_email="${sa_name}@${PROJECT_ID}.iam.gserviceaccount.com"

  if gcloud iam service-accounts describe "${sa_email}" --project "${PROJECT_ID}" >/dev/null 2>&1; then
    echo "Service account exists: ${sa_email}"
    return
  fi

  run_cmd gcloud iam service-accounts create "${sa_name}" \
    --project "${PROJECT_ID}" \
    --display-name "${display_name}"
}

echo "Deploying GSC reporting infrastructure"
echo "Project: ${PROJECT_ID}"
echo "Region: ${REGION}"
echo "Scheduler location: ${SCHEDULER_LOCATION}"
echo "Site URL: ${SITE_URL}"
echo "Cloud Run job: ${JOB_NAME}"
echo "Scheduler job: ${SCHEDULER_JOB_NAME}"

run_cmd gcloud services enable \
  run.googleapis.com \
  cloudscheduler.googleapis.com \
  artifactregistry.googleapis.com \
  cloudbuild.googleapis.com \
  iam.googleapis.com \
  iamcredentials.googleapis.com \
  searchconsole.googleapis.com \
  --project "${PROJECT_ID}"

if ! gcloud artifacts repositories describe "${ARTIFACT_REPO}" \
  --location "${REGION}" \
  --project "${PROJECT_ID}" >/dev/null 2>&1; then
  run_cmd gcloud artifacts repositories create "${ARTIFACT_REPO}" \
    --project "${PROJECT_ID}" \
    --repository-format docker \
    --location "${REGION}" \
    --description "Container images for SEO automation jobs"
else
  echo "Artifact Registry repo exists: ${ARTIFACT_REPO}"
fi

ensure_service_account "${RUNTIME_SA_NAME}" "SEO GSC Cloud Run Job Runtime"
ensure_service_account "${SCHEDULER_SA_NAME}" "SEO GSC Scheduler Invoker"

# Allow runtime service account to mint scoped tokens for itself via IAMCredentials API.
run_cmd gcloud iam service-accounts add-iam-policy-binding "${RUNTIME_SA_EMAIL}" \
  --project "${PROJECT_ID}" \
  --member "serviceAccount:${RUNTIME_SA_EMAIL}" \
  --role roles/iam.serviceAccountTokenCreator \
  --quiet

# Ensure Cloud Build worker identities can read source staging objects and push to Artifact Registry.
ensure_project_binding "serviceAccount:${COMPUTE_SA_EMAIL}" "roles/storage.objectViewer"
ensure_project_binding "serviceAccount:${COMPUTE_SA_EMAIL}" "roles/storage.objectCreator"
ensure_project_binding "serviceAccount:${COMPUTE_SA_EMAIL}" "roles/artifactregistry.writer"
ensure_project_binding "serviceAccount:${COMPUTE_SA_EMAIL}" "roles/logging.logWriter"
ensure_project_binding "serviceAccount:${CLOUD_BUILD_SA_EMAIL}" "roles/storage.objectViewer"
ensure_project_binding "serviceAccount:${CLOUD_BUILD_SA_EMAIL}" "roles/storage.objectCreator"
ensure_project_binding "serviceAccount:${CLOUD_BUILD_SA_EMAIL}" "roles/artifactregistry.writer"
ensure_project_binding "serviceAccount:${CLOUD_BUILD_SA_EMAIL}" "roles/logging.logWriter"

BUILD_CONTEXT="$(mktemp -d)"
cp scripts/seo/gsc-daily-report.mjs "${BUILD_CONTEXT}/gsc-daily-report.mjs"
cp scripts/seo/Dockerfile.gsc-report "${BUILD_CONTEXT}/Dockerfile"

run_cmd gcloud builds submit \
  --project "${PROJECT_ID}" \
  --tag "${IMAGE_URI}" \
  "${BUILD_CONTEXT}"

JOB_ARGS=(
  "--site-url"
  "${SITE_URL}"
  "--days"
  "${DAYS}"
  "--min-impressions"
  "${MIN_IMPRESSIONS}"
  "--low-ctr-threshold"
  "${LOW_CTR_THRESHOLD}"
  "--top"
  "${TOP_LIMIT}"
)

if [[ -n "${MAX_LOW_CTR_PAGES}" ]]; then
  JOB_ARGS+=("--max-low-ctr-pages" "${MAX_LOW_CTR_PAGES}")
fi

if [[ -n "${MAX_LOW_CTR_IMPRESSIONS}" ]]; then
  JOB_ARGS+=("--max-low-ctr-impressions" "${MAX_LOW_CTR_IMPRESSIONS}")
fi

ARGS_CSV=""
for arg in "${JOB_ARGS[@]}"; do
  if [[ -z "${ARGS_CSV}" ]]; then
    ARGS_CSV="${arg}"
  else
    ARGS_CSV="${ARGS_CSV},${arg}"
  fi
done

run_cmd gcloud run jobs deploy "${JOB_NAME}" \
  --project "${PROJECT_ID}" \
  --region "${REGION}" \
  --image "${IMAGE_URI}" \
  --service-account "${RUNTIME_SA_EMAIL}" \
  --max-retries 0 \
  --task-timeout 900s \
  --memory 512Mi \
  --cpu 1 \
  --args="${ARGS_CSV}"

run_cmd gcloud run jobs add-iam-policy-binding "${JOB_NAME}" \
  --project "${PROJECT_ID}" \
  --region "${REGION}" \
  --member "serviceAccount:${SCHEDULER_SA_EMAIL}" \
  --role roles/run.invoker

if gcloud scheduler jobs describe "${SCHEDULER_JOB_NAME}" \
  --project "${PROJECT_ID}" \
  --location "${SCHEDULER_LOCATION}" >/dev/null 2>&1; then
  run_cmd gcloud scheduler jobs update http "${SCHEDULER_JOB_NAME}" \
    --project "${PROJECT_ID}" \
    --location "${SCHEDULER_LOCATION}" \
    --schedule "${SCHEDULE}" \
    --time-zone "${TIME_ZONE}" \
    --http-method POST \
    --uri "${RUN_JOB_URI}" \
    --oauth-service-account-email "${SCHEDULER_SA_EMAIL}" \
    --oauth-token-scope "https://www.googleapis.com/auth/cloud-platform" \
    --update-headers "Content-Type=application/json" \
    --message-body '{}'
else
  run_cmd gcloud scheduler jobs create http "${SCHEDULER_JOB_NAME}" \
    --project "${PROJECT_ID}" \
    --location "${SCHEDULER_LOCATION}" \
    --schedule "${SCHEDULE}" \
    --time-zone "${TIME_ZONE}" \
    --http-method POST \
    --uri "${RUN_JOB_URI}" \
    --oauth-service-account-email "${SCHEDULER_SA_EMAIL}" \
    --oauth-token-scope "https://www.googleapis.com/auth/cloud-platform" \
    --headers "Content-Type=application/json" \
    --message-body '{}'
fi

if [[ "${SKIP_TEST_RUN}" -eq 0 ]]; then
  run_cmd gcloud run jobs execute "${JOB_NAME}" \
    --project "${PROJECT_ID}" \
    --region "${REGION}" \
    --wait
fi

echo
echo "Setup complete."
echo "Runtime service account (add to Search Console property access): ${RUNTIME_SA_EMAIL}"
echo "Cloud Run job: ${JOB_NAME}"
echo "Cloud Scheduler job: ${SCHEDULER_JOB_NAME}"
echo "Scheduler cron/timezone: ${SCHEDULE} (${TIME_ZONE})"
echo
echo "To view recent executions:"
echo "  gcloud run jobs executions list --project ${PROJECT_ID} --region ${REGION} --job ${JOB_NAME}"
