export namespace backend {
	
	export class SupportedLanguage {
	    code: string;
	    name: string;
	    english_name: string;
	
	    static createFrom(source: any = {}) {
	        return new SupportedLanguage(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.code = source["code"];
	        this.name = source["name"];
	        this.english_name = source["english_name"];
	    }
	}
	export class Health {
	    status: string;
	    translator_ready: boolean;
	    translator_status: string;
	    ocr_loaded: boolean;
	    device_info?: Record<string, any>;
	    provider?: string;
	    model_missing?: boolean;
	    supported_languages?: SupportedLanguage[];
	
	    static createFrom(source: any = {}) {
	        return new Health(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.status = source["status"];
	        this.translator_ready = source["translator_ready"];
	        this.translator_status = source["translator_status"];
	        this.ocr_loaded = source["ocr_loaded"];
	        this.device_info = source["device_info"];
	        this.provider = source["provider"];
	        this.model_missing = source["model_missing"];
	        this.supported_languages = this.convertValues(source["supported_languages"], SupportedLanguage);
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class ModelDownloadStatus {
	    state: string;
	    progress: number;
	    message?: string;
	    error?: string;
	
	    static createFrom(source: any = {}) {
	        return new ModelDownloadStatus(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.state = source["state"];
	        this.progress = source["progress"];
	        this.message = source["message"];
	        this.error = source["error"];
	    }
	}
	export class ModelInfo {
	    path: string;
	    name: string;
	    size_bytes: number;
	    active: boolean;
	    installed?: boolean;
	
	    static createFrom(source: any = {}) {
	        return new ModelInfo(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.path = source["path"];
	        this.name = source["name"];
	        this.size_bytes = source["size_bytes"];
	        this.active = source["active"];
	        this.installed = source["installed"];
	    }
	}
	export class ModelCatalog {
	    provider: string;
	    models: ModelInfo[];
	    active_model: string;
	    recommended_model: ModelInfo;
	    download: ModelDownloadStatus;
	
	    static createFrom(source: any = {}) {
	        return new ModelCatalog(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.provider = source["provider"];
	        this.models = this.convertValues(source["models"], ModelInfo);
	        this.active_model = source["active_model"];
	        this.recommended_model = this.convertValues(source["recommended_model"], ModelInfo);
	        this.download = this.convertValues(source["download"], ModelDownloadStatus);
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	
	

}

export namespace config {
	
	export class Config {
	    hotkey: string;
	    hotkey_display: string;
	    main_window_hotkey: string;
	    main_window_hotkey_display: string;
	    settings_hotkey?: string;
	    settings_hotkey_display?: string;
	    target_language: string;
	    selection_target_language: string;
	    translation_provider: string;
	    local_model: string;
	    api_base_url: string;
	    api_key: string;
	    api_model: string;
	    ocr_enabled: boolean;
	    ocr_hotkey: string;
	    ocr_hotkey_display: string;
	    logging_enabled: boolean;
	    server_port: number;
	    theme: string;
	    acceleration_device: string;
	    cpu_threads: number;
	    ui_idle_minutes: number;
	    ai_idle_minutes: number;
	    launch_at_login: boolean;
	    model_download_source: string;
	    model_download_base_url: string;
	
	    static createFrom(source: any = {}) {
	        return new Config(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.hotkey = source["hotkey"];
	        this.hotkey_display = source["hotkey_display"];
	        this.main_window_hotkey = source["main_window_hotkey"];
	        this.main_window_hotkey_display = source["main_window_hotkey_display"];
	        this.settings_hotkey = source["settings_hotkey"];
	        this.settings_hotkey_display = source["settings_hotkey_display"];
	        this.target_language = source["target_language"];
	        this.selection_target_language = source["selection_target_language"];
	        this.translation_provider = source["translation_provider"];
	        this.local_model = source["local_model"];
	        this.api_base_url = source["api_base_url"];
	        this.api_key = source["api_key"];
	        this.api_model = source["api_model"];
	        this.ocr_enabled = source["ocr_enabled"];
	        this.ocr_hotkey = source["ocr_hotkey"];
	        this.ocr_hotkey_display = source["ocr_hotkey_display"];
	        this.logging_enabled = source["logging_enabled"];
	        this.server_port = source["server_port"];
	        this.theme = source["theme"];
	        this.acceleration_device = source["acceleration_device"];
	        this.cpu_threads = source["cpu_threads"];
	        this.ui_idle_minutes = source["ui_idle_minutes"];
	        this.ai_idle_minutes = source["ai_idle_minutes"];
	        this.launch_at_login = source["launch_at_login"];
	        this.model_download_source = source["model_download_source"];
	        this.model_download_base_url = source["model_download_base_url"];
	    }
	}

}

export namespace translationhistory {
	
	export class Entry {
	    id: string;
	    created_at: string;
	    source: string;
	    result: string;
	    provider: string;
	    target_language: string;
	    mode?: string;
	
	    static createFrom(source: any = {}) {
	        return new Entry(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.id = source["id"];
	        this.created_at = source["created_at"];
	        this.source = source["source"];
	        this.result = source["result"];
	        this.provider = source["provider"];
	        this.target_language = source["target_language"];
	        this.mode = source["mode"];
	    }
	}

}

export namespace uidaemon {
	
	export class ResultPayload {
	    source: string;
	    result: string;
	    error: string;
	    loading: boolean;
	    elapsed_ms?: number;
	
	    static createFrom(source: any = {}) {
	        return new ResultPayload(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.source = source["source"];
	        this.result = source["result"];
	        this.error = source["error"];
	        this.loading = source["loading"];
	        this.elapsed_ms = source["elapsed_ms"];
	    }
	}
	export class Status {
	    ready: boolean;
	    mode: string;
	    visible: boolean;
	    settings_open: boolean;
	    hotkeys_paused: boolean;
	
	    static createFrom(source: any = {}) {
	        return new Status(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.ready = source["ready"];
	        this.mode = source["mode"];
	        this.visible = source["visible"];
	        this.settings_open = source["settings_open"];
	        this.hotkeys_paused = source["hotkeys_paused"];
	    }
	}

}

export namespace wailsui {
	
	export class OCRResult {
	    text: string;
	    elapsed_ms: number;
	
	    static createFrom(source: any = {}) {
	        return new OCRResult(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.text = source["text"];
	        this.elapsed_ms = source["elapsed_ms"];
	    }
	}
	export class PickedImage {
	    canceled: boolean;
	    file_name?: string;
	    data_url?: string;
	    elapsed_ms: number;
	
	    static createFrom(source: any = {}) {
	        return new PickedImage(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.canceled = source["canceled"];
	        this.file_name = source["file_name"];
	        this.data_url = source["data_url"];
	        this.elapsed_ms = source["elapsed_ms"];
	    }
	}
	export class ResultView {
	    source: string;
	    result: string;
	    error: string;
	    loading: boolean;
	    elapsed_ms?: number;
	
	    static createFrom(source: any = {}) {
	        return new ResultView(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.source = source["source"];
	        this.result = source["result"];
	        this.error = source["error"];
	        this.loading = source["loading"];
	        this.elapsed_ms = source["elapsed_ms"];
	    }
	}
	export class TranslateResult {
	    source: string;
	    result: string;
	    elapsed_ms: number;
	
	    static createFrom(source: any = {}) {
	        return new TranslateResult(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.source = source["source"];
	        this.result = source["result"];
	        this.elapsed_ms = source["elapsed_ms"];
	    }
	}
	export class UIState {
	    config: config.Config;
	    health: backend.Health;
	    mode: string;
	    result: ResultView;
	    startup_loading: boolean;
	    startup_status: string;
	    startup_error: string;
	    settings_open: boolean;
	    settings_window: boolean;
	    visible: boolean;
	
	    static createFrom(source: any = {}) {
	        return new UIState(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.config = this.convertValues(source["config"], config.Config);
	        this.health = this.convertValues(source["health"], backend.Health);
	        this.mode = source["mode"];
	        this.result = this.convertValues(source["result"], ResultView);
	        this.startup_loading = source["startup_loading"];
	        this.startup_status = source["startup_status"];
	        this.startup_error = source["startup_error"];
	        this.settings_open = source["settings_open"];
	        this.settings_window = source["settings_window"];
	        this.visible = source["visible"];
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}

}

