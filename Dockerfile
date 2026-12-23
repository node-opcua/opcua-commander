# to build
#    docker build . -t opcua-commander
# to run
#    docker run -it opcua-commander -e opc.tcp://localhost:26543

FROM node:24-alpine AS build
WORKDIR /src
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build && mkdir /out && npm pack --pack-destination /out

# only the packed app goes in the image: it holds all its libraries
FROM node:24-alpine
COPY --from=build /out/ /tmp/app/
RUN npm install --global /tmp/app/*.tgz && rm -rf /tmp/app
ENTRYPOINT ["opcua-commander"]
