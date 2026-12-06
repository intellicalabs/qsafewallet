# qsafewallet Docker targets. `make` alone runs deploy-test.
.DEFAULT_GOAL := deploy-test
.PHONY: deploy-test down logs

COMPOSE ?= docker compose

## Build the images, start web and gateway, wait for health and smoke test them.
deploy-test:
	@bash docker/deploy-test.sh

## Stop and remove the containers (named volumes are kept).
down:
	@$(COMPOSE) --profile agent down --remove-orphans

## Follow the logs of all running services.
logs:
	@$(COMPOSE) --profile agent logs -f --tail 100
