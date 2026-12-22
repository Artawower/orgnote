package configs

import (
	"net"
	"net/url"
	"os"
)

func mongoURI() string {
	uri := url.URL{Scheme: "mongodb", Host: "127.0.0.1:27017"}
	if host := os.Getenv("MONGO_URL"); host != "" {
		port := os.Getenv("MONGO_PORT")
		if port == "" {
			port = "27017"
		}
		uri.Host = net.JoinHostPort(host, port)
		if user := os.Getenv("MONGO_USERNAME"); user != "" {
			uri.User = url.UserPassword(user, os.Getenv("MONGO_PASSWORD"))
		}
	}
	if set := os.Getenv("MONGO_REPLICA_SET"); set != "" {
		uri.Path = "/"
		uri.RawQuery = url.Values{"replicaSet": {set}}.Encode()
	}
	return uri.String()
}
