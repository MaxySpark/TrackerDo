import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";

export default Alchemy.Stack(
  "TrackerDo",
  {
    providers: Cloudflare.providers(),
    state: Alchemy.localState(),
  },
  Effect.gen(function* () {
    const turboCacheBucket = yield* Cloudflare.R2.Bucket("TurboCacheBucket", {
      name: "trackerdo-turbo-cache",
    });

    const assetsBucket = yield* Cloudflare.R2.Bucket("AssetsBucket", {
      name: "trackerdo-assets",
    });

    const database = yield* Cloudflare.D1.Database("TrackerDoDb", {
      name: "trackerdo-db",
    });

    const sessionKv = yield* Cloudflare.KV.Namespace("SessionKv", {
      title: "trackerdo-sessions",
    });

    const ingestQueue = yield* Cloudflare.Queues.Queue("IngestQueue", {
      name: "trackerdo-ingest-queue",
    });

    return {
      turboCacheBucket: turboCacheBucket.bucketName,
      assetsBucket: assetsBucket.bucketName,
      databaseId: database.databaseId,
      sessionKvId: sessionKv.namespaceId,
      ingestQueueId: ingestQueue.queueId,
      landingAssetsDir: "../apps/landing/dist",
      webAssetsDir: "../apps/web/dist",
    };
  }),
);
