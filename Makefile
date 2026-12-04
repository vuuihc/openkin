.PHONY: build ui go-build release setup-dev dev check test stream-health desktop-dev desktop-rebuild desktop-dist desktop-icons clean

VERSION ?= 0.0.0-dev
RELEASE_LDFLAGS := -s -w -X main.version=$(VERSION)

build: ui go-build

ui:
	cd ui && npm ci && npm run build

go-build:
	go build -o kin ./cmd/kin
	./scripts/dev-sign.sh kin

release: ui
	@mkdir -p dist
	GOOS=darwin GOARCH=arm64 go build -trimpath -ldflags "$(RELEASE_LDFLAGS)" -o dist/kin-darwin-arm64 ./cmd/kin
	GOOS=darwin GOARCH=amd64 go build -trimpath -ldflags "$(RELEASE_LDFLAGS)" -o dist/kin-darwin-amd64 ./cmd/kin
	GOOS=linux GOARCH=amd64 go build -trimpath -ldflags "$(RELEASE_LDFLAGS)" -o dist/kin-linux-amd64 ./cmd/kin
	GOOS=linux GOARCH=arm64 go build -trimpath -ldflags "$(RELEASE_LDFLAGS)" -o dist/kin-linux-arm64 ./cmd/kin
	cd dist && shasum -a 256 kin-* > SHA256SUMS
	@ls -1 dist/

setup-dev:
	./scripts/setup-dev.sh

dev:
	./scripts/dev.sh $(ARGS)

check:
	./scripts/check.sh

test:
	./scripts/check.sh --full

stream-health:
	./scripts/stream-health-check.sh

desktop-dev: go-build desktop-icons
	cd desktop && npm install && npm run dev

desktop-rebuild:
	./scripts/desktop-rebuild.sh

desktop-dist: build desktop-icons
	mkdir -p desktop/resources
	cp -f kin desktop/resources/kin
	chmod +x desktop/resources/kin
	cd desktop && npm install && npm run dist

desktop-icons:
	cd desktop && node scripts/gen-icons.mjs

clean:
	rm -f kin
	rm -rf .kin-dev web/dist
	mkdir -p web/dist
	printf '%s\n' '<!doctype html><title>Kin</title><p>UI not built. Run make build.</p>' > web/dist/index.html
	rm -rf ui/node_modules ui/dist
	rm -rf desktop/node_modules desktop/dist desktop/dist-electron desktop/resources/kin
