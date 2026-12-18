# MicroservicoGo service (Gin + GORM). Shared by both services; the build context selects one:
# sources/repos/MicroservicoGo/services/estoque or .../services/faturamento.
# go.mod declares `go 1.27.0`, so the builder must be Go 1.27 or newer.
FROM golang:1.27.5-alpine@sha256:8a75a689dd0c842764e6df05ff6d8a06fd2c2824f3668352f747bef28e6b39fa AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY . .
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/service .

FROM alpine:3.20.10@sha256:d9e853e87e55526f6b2917df91a2115c36dd7c696a35be12163d44e6e2a4b6bc
COPY --from=build /out/service /usr/local/bin/service
USER nobody
CMD ["service"]
