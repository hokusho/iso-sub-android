-keep class com.isosub.android.** { *; }
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}
