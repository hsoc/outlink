# The watch never links transport or crypto code, so the default optimized
# rules are sufficient. Keep protocol data classes for JSON/reflection-free
# parsing and Play services entry points referenced from the manifest.
-keep class io.github.hsoc.outlink.wear.service.WatchListenerService { *; }
-keep class io.github.hsoc.outlink.wear.notifications.WatchReplyReceiver { *; }
