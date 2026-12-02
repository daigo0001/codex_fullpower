FROM mcr.microsoft.com/dotnet/sdk:10.0 AS build
WORKDIR /src
COPY LabApi.csproj NuGet.Config ./
RUN dotnet restore LabApi.csproj
COPY Program.cs ./
RUN dotnet publish LabApi.csproj -c Release --no-restore -o /publish

FROM mcr.microsoft.com/dotnet/aspnet:10.0 AS runtime
ARG APP_VERSION=1.0
ENV LAB_VERSION=$APP_VERSION
ENV ASPNETCORE_HTTP_PORTS=8080
WORKDIR /app
RUN apt-get update \
    && apt-get install -y --no-install-recommends curl \
    && rm -rf /var/lib/apt/lists/* \
    && mkdir -p /data \
    && chown "$APP_UID:$APP_UID" /data
COPY --from=build /publish/ ./
USER $APP_UID
EXPOSE 8080
ENTRYPOINT ["dotnet", "LabApi.dll"]
