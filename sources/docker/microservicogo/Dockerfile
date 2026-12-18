# MicroservicoGo service (Gin + GORM). Shared by both services; the build context selects one:
# sources/repos/MicroservicoGo/services/estoque or .../services/faturamento.
# go.mod declares `go 1.27.0`, so the builder must be Go 1.27 or newer.
FROM golang:1.27-alpine AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY . .
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/service .

FROM alpine:3.20
COPY --from=build /out/service /usr/local/bin/service
USER nobody
CMD ["service"]
